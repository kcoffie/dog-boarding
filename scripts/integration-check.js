/* global process */
/**
 * Integration check — independent verification of sync health.
 *
 * WHY this is decoupled from src/lib/scraper/ for Steps 2–5:
 *   The sync pipeline parses raw HTML with regexes. If that parser has a bug,
 *   using the same parser here would confirm its wrong output and call it a
 *   pass. Steps 2–5 use two independent signal paths instead:
 *
 *   1. Playwright renders the schedule page in a real browser, then
 *      document.querySelectorAll reads the live DOM — no regex, no raw HTML.
 *   Both signals are compared against the DB to catch bugs the sync pipeline
 *   cannot catch about itself.
 *
 * WHY NON_BOARDING_PATTERNS uses the shared SCRAPER_CONFIG.nonBoardingPatterns:
 *   Single source of truth — all sync paths (browser UI via sync.js, Vercel
 *   crons via syncRunner.js, and this check) share one definition in config.js.
 *   The independent verification signal is Playwright rendering the live DOM,
 *   not a duplicate copy of the filter logic.
 *
 * Flow:
 *   0. Sync-before-compare: run schedule sync + drain detail queue so any
 *      bookings added since the midnight cron are in the DB before we compare.
 *      Non-fatal — if sync fails, the check continues with the current DB state.
 *   1. Load the stored booking-site session from site_access (the crons' session; never logs in)
 *   2. Playwright: render /schedule, extract appointment IDs
 *      from live DOM links (boarding + daytime)
 *   3. Supabase: query boardings overlapping today → today+7d; query daytime_appointments for today
 *   4. Compare → flag missing IDs, Unknown dog names (boarding);
 *      flag missing daytime events (daytime smoke check)
 *   5. Send the text report to Kate's alert channel (sendAlert → Telegram, REQ-652);
 *      exit 1 when the report was needed but not delivered
 *
 * Required env vars (GitHub Actions Repository secrets):
 *   VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *   TELEGRAM_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID
 */

import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { alertAndLog, exitCodeAfterAlert } from '../src/lib/alertKate.js';
import { writeCronHealth } from '../api/_cronHealth.js';
import { runScheduleSync, drainDetailQueue, DRAIN_STOP_ACTIONS } from '../src/lib/scraper/syncRunner.js';
import { resetStuck } from '../src/lib/scraper/syncQueue.js';
import { getSiteSession, tripBreaker, throttleReason } from '../src/lib/scraper/siteAccess.js';
import { SCRAPER_CONFIG } from '../src/lib/scraper/config.js';
import { siteNow } from '../src/utils/siteClock.js';

const BASE_URL = 'https://agirlandyourdog.com';
const WINDOW_DAYS = 7;
const PLAYWRIGHT_TIMEOUT_MS = 30_000;

// The 1am PDT run (08:00 UTC) is the daily baseline — always send its report.
// Runs 2 (9am PDT, 16:00 UTC) and 3 (5pm PDT, 00:00 UTC) are suppressed when
// the check passes — if nothing is wrong, a repeat "all good" message is noise.
// Manual workflow_dispatch has an empty schedule string — treat as always-send.
const FIRST_RUN_SCHEDULE = '0 8 * * *';
const alwaysSend =
  !process.env.INTEGRATION_CHECK_SCHEDULE ||
  process.env.INTEGRATION_CHECK_SCHEDULE === FIRST_RUN_SCHEDULE;

// Non-boarding title filter — uses the canonical definition from config.js so
// all sync execution paths (browser UI, Vercel crons, integration check) behave
// identically. See SCRAPER_CONFIG.nonBoardingPatterns for the full rationale.
function isBoardingTitle(title) {
  return !SCRAPER_CONFIG.nonBoardingPatterns.some(re => re.test(title));
}

// Daycare-only filter — local to integration-check only. NOT added to
// config.js/nonBoardingPatterns because "PG 3/23-30" style titles ARE real
// boardings that must sync. These patterns only appear in the integration
// check context where the pricing filter (which correctly excludes daycares)
// cannot run without fetching detail pages.
//
// Confirmed false positives (31 total March 2026; +2 April 2026; +1 April 2026):
//   - PG daycare with delimiters: "P/G M/T/W/Th", "PG:FT", "PG: MWTH OFF OFF", etc.
//   - PG daycare with concatenated days: "P/G MTWTH", "P/G TWTH", "PG:WTH"
//   - Make up days: "Sprout — Make up days T.F"
//   - No charge: "Peanut — No charge"
//   - Weekend standalone daycare: "Weekend Daycare" (April 2026)
//   - New client initial eval: "N/C Waffles 3/23-26" (April 2026) — N/C = new client,
//     always an Initial Evaluation daytime visit, never an overnight boarding.
//     The sync filters this via the detail-page service_type ("Initial Evaluation"
//     matches /initial\s+eval/i in nonBoardingPatterns); the integration check only
//     sees the schedule title, so the N/C prefix must be caught here.
//   - Daycare Add-On Day: "4/21" (bare date, no range) — April 2026. These appear as
//     /schedule/a/ boarding-style links but the sync skips them via pricing: "all day
//     services (Daycare Add-On Day)". Real overnight boardings always show a date range
//     like "4/21-25"; a bare date is never an overnight stay.
//   - Weekend daycare: "Wknd DC 10/24" — October 2026 (#272). Its detail page is
//     category DC, so the sync never imports it; nonBoardingPatterns misses it
//     because /^(d\/c|dc)\b/ is anchored to the start of the title. Only "Wknd DC" /
//     "Weekend DC" without a date range is matched, never a bare DC: real boardings can name the
//     "DC full-time" tier (#198).
//
// Two PG patterns are needed:
//   1. Delimited days — uses \b word boundaries (catches M/T/W/Th, PG FT, etc.)
//   2. Concatenated days — TH must come before single letters in the alternation
//      so "MTWTH" parses as M+T+W+TH rather than M+T+W+T with a leftover H.
const DAYCARE_ONLY_PATTERNS = [
  /\bP\/?G\b.*\b(M|T|W|Th|F|FT|OFF)\b/i,
  /\bP\/?G[: .]?\s*(?:TH|[MTWF])+\b/i,
  /make.?up days/i,
  /no charge/i,
  /\bdaycare\b/i,
  /\bN\/C\b/i,
  /^\d+\/\d+$/, // bare date "4/21" — Daycare Add-On Day; real boardings show ranges like "4/21-25"
  // "Wknd DC 10/24" — weekend daycare (#272). A title with a date range still alerts:
  // a hidden boarding is worse than a false alert.
  /^(?!.*\d+\/\d+\s*(?:-|–|to)\s*\d).*\b(?:wknd|weekend)\s+d\/?c\b/i,
];
export function isDaycareOnlyTitle(title) {
  return DAYCARE_ONLY_PATTERNS.some(re => re.test(title));
}

// Daytime service category IDs — mirrors SERVICE_CATS in daytimeSchedule.js.
// Defined here independently to preserve signal isolation from src/.
const DAYTIME_CAT_IDS = [5634, 7431]; // DC, PG

// ---------------------------------------------------------------------------
// Client factories
// ---------------------------------------------------------------------------

function getSupabase() {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing VITE_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, key);
}

// ---------------------------------------------------------------------------
// Step 1: Load session cookies from Supabase
// ---------------------------------------------------------------------------

/**
 * The stored session, or { blocked: true } while the breaker is tripped (#324), or null when
 * there's no usable session. A failed read throws (the run fails rather than guessing).
 */
/** Trip the breaker for a 429/403 on the browser check's page load. The breaker alerts. Exit 0. */
export async function stopOnThrottle(supabase, err) {
  console.error('[IntegCheck] %s: tripping the breaker', err.message);
  await tripBreaker(supabase, throttleReason(err.status, err.url));
  return 0;
}

export async function loadSession(supabase) {
  console.log('[IntegCheck] Loading the stored session from site_access...');
  try {
    return { cookies: await getSiteSession(supabase) };
  } catch (err) {
    if (err.code === 'SITE_BLOCKED') return { blocked: true };
    if (err.code === 'NO_SESSION') {
      console.log('[IntegCheck] %s', err.message);
      return null;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Step 2: Playwright — render the schedule page
// ---------------------------------------------------------------------------

/**
 * Parse a raw "name=value; name2=value2" cookie string into structured objects
 * for context.addCookies(). Setting cookies as structured objects (vs. extra
 * HTTP headers) ensures they persist across XHR requests the page's JS makes.
 */
function parseCookieString(raw, domain) {
  return raw
    .split(';')
    .map(part => {
      const idx = part.indexOf('=');
      if (idx === -1) return null;
      return {
        name: part.slice(0, idx).trim(),
        value: part.slice(idx + 1).trim(),
        domain,
        path: '/',
        secure: true,
      };
    })
    .filter(Boolean);
}

/**
 * Render the schedule page in a headless Chromium browser and return:
 *   - boardingAppointments: Array<{id, title}> — boarding candidates from live DOM
 *   - daytimeAppointments: Array<{id, catId, dayTs, title}> — DC/PG events from live DOM
 *
 * Signal independence: document.querySelectorAll reads the rendered DOM after
 * JavaScript execution — completely different from regex on raw server HTML.
 *
 * Browser is always closed via try/finally, even if evaluate throws.
 */
/** The browser check's page load answered 429/403: main() trips the breaker (#324). */
export class PageThrottled extends Error {
  constructor(status, url) {
    super(`Booking site answered ${status} to the schedule page`);
    this.name = 'PageThrottled';
    this.status = status;
    this.url = url;
  }
}

async function scrapeWithPlaywright(cookieString) {
  console.log('[IntegCheck] Launching headless Chromium...');
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      viewport: { width: 1280, height: 900 },
    });

    const cookies = parseCookieString(cookieString, 'agirlandyourdog.com');
    console.log('[IntegCheck] Injecting %d cookies into browser context', cookies.length);
    await context.addCookies(cookies);

    const page = await context.newPage();
    const scheduleUrl = `${BASE_URL}/schedule`;

    console.log('[IntegCheck] Navigating to %s...', scheduleUrl);
    const response = await page.goto(scheduleUrl, { waitUntil: 'networkidle', timeout: PLAYWRIGHT_TIMEOUT_MS });
    console.log('[IntegCheck] Page loaded — HTTP %d', response.status());
    if (response.status() === 429 || response.status() === 403) {
      throw new PageThrottled(response.status(), scheduleUrl);
    }

    // Detect session rejection — AGYD redirects to login if cookies are stale
    const isLoginPage = await page.locator('input[type="password"]').count();
    if (isLoginPage > 0) {
      throw new Error('SESSION_REJECTED — AGYD served login page. Run cron-auth to refresh session.');
    }

    // Extract appointment IDs + titles from rendered DOM.
    // Boarding: schedule/a/ links. Daytime: .day-event links with cat-{id} class.
    // Reads the live post-JS DOM — different failure surface than cron-schedule regex parser.
    console.log('[IntegCheck] Extracting appointment links from rendered DOM...');
    const { allBoardingAppts, daytimeAppointments } = await page.evaluate((daytimeCatIds) => {
      const seenBoarding = new Set();
      const allBoardingAppts = [];
      document.querySelectorAll('a[href*="/schedule/a/"]').forEach(a => {
        const m = a.href.match(/\/schedule\/a\/([^/]+)\/\d+/);
        if (!m) return;
        const id = m[1];
        if (seenBoarding.has(id)) return;
        seenBoarding.add(id);
        const title = a.querySelector('.day-event-title')?.textContent?.trim() ?? '';
        const petName = a.querySelector('.event-pet')?.textContent?.trim() ?? '';
        allBoardingAppts.push({ id, title, petName });
      });

      const seenDaytime = new Set();
      const daytimeAppointments = [];
      document.querySelectorAll('a.day-event').forEach(a => {
        const catMatch = a.className.match(/\bcat-(\d+)\b/);
        if (!catMatch) return;
        const catId = parseInt(catMatch[1], 10);
        if (!daytimeCatIds.includes(catId)) return;
        const id = a.dataset.id;
        const dayTs = parseInt(a.dataset.ts || '0', 10);
        // A recurring visit keeps its ID across days: one entry per ID and day (#387)
        const key = `${id}|${dayTs}`;
        if (!id || seenDaytime.has(key)) return;
        seenDaytime.add(key);
        const title = a.querySelector('.day-event-title')?.textContent?.trim() ?? '';
        const petName = a.querySelector('.event-pet')?.textContent?.trim() ?? '';
        daytimeAppointments.push({ id, catId, dayTs, title, petName });
      });

      return { allBoardingAppts, daytimeAppointments };
    }, DAYTIME_CAT_IDS);

    const boardingAppointments = allBoardingAppts
      .filter(a => isBoardingTitle(a.title))
      .filter(a => !isDaycareOnlyTitle(a.title));
    console.log(
      '[IntegCheck] DOM boarding links: %d total, %d candidates after non-boarding + daycare-only filter',
      allBoardingAppts.length,
      boardingAppointments.length,
    );
    console.log('[IntegCheck] DOM daytime events: %d DC/PG events extracted', daytimeAppointments.length);

    return { boardingAppointments, daytimeAppointments };
  } finally {
    // Always close the browser — even if evaluate threw.
    await browser.close();
  }
}

// ---------------------------------------------------------------------------
// Step 3: Query DB
// ---------------------------------------------------------------------------

async function queryDbBoardings(supabase) {
  // Lower bound: 7 days ago — the schedule page shows the current week plus
  // some days of the previous week, so past-departed boardings still visible
  // on the page must be included or they'd be falsely flagged as missing.
  const windowStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  windowStart.setUTCHours(0, 0, 0, 0);
  const windowEnd = new Date(Date.now() + WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

  console.log('[IntegCheck] Querying DB for boardings overlapping past 7d → today+%dd (%s → %s)...', WINDOW_DAYS, windowStart.toISOString(), windowEnd);

  const { data, error } = await supabase
    .from('boardings')
    .select('external_id, arrival_datetime, departure_datetime, dogs(name)')
    .lte('arrival_datetime', windowEnd)
    .gte('departure_datetime', windowStart.toISOString());

  if (error) throw error;

  const boardings = (data || []).map(b => ({
    external_id: b.external_id,
    dog_name: b.dogs?.name ?? 'Unknown',
    arrival: b.arrival_datetime,
    departure: b.departure_datetime,
  }));

  console.log('[IntegCheck] DB returned %d boarding(s) in window', boardings.length);
  return boardings;
}

/**
 * San Francisco's date, YYYY-MM-DD (#387): the runner's own date is UTC, so its 00:00 UTC run would
 * check San Francisco's tomorrow.
 */
export function siteToday(now = new Date()) {
  return siteNow(now).slice(0, 10);
}

export async function queryDbDaytimeAppointments(supabase, todayStr) {
  console.log('[IntegCheck] Querying DB for current DC/PG daytime appointments on %s...', todayStr);

  // The rows the roster reads (#387): DC/PG, still on the schedule
  const { data, error } = await supabase
    .from('daytime_appointments')
    .select('external_id, service_category, title, pet_names')
    .eq('appointment_date', todayStr)
    .in('service_category', ['DC', 'PG'])
    .is('gone_at', null);

  if (error) throw error;

  const appointments = (data || []).map(a => ({
    external_id: a.external_id,
    service_category: a.service_category,
    title: a.title,
    petName: (a.pet_names || []).join(', '),
  }));

  console.log('[IntegCheck] DB returned %d daytime appointment(s) for today', appointments.length);
  return appointments;
}

// ---------------------------------------------------------------------------
// Step 5: Compare
// ---------------------------------------------------------------------------

/**
 * Two checks:
 *   1. Schedule IDs missing from DB — scraped but never synced
 *   2. DB boardings with "Unknown" dog name — name extraction failed during sync
 */
function compareResults(scraped, dbBoardings) {
  const issues = [];
  const dbIds = new Set(dbBoardings.map(b => b.external_id).filter(Boolean));

  // Check 1: IDs on schedule not in DB
  for (const appt of scraped) {
    if (!dbIds.has(appt.id)) {
      const label = appt.petName ? `${appt.petName} — ${appt.title}` : appt.title;
      console.log('[IntegCheck] ⚠️  Missing from DB: %s ("%s")', appt.id, label);
      issues.push(`Missing from DB: ${label} (${appt.id})`);
    }
  }

  // Check 2: DB boardings with Unknown dog name in the current window.
  // dog_name is always set (defaults to 'Unknown' in queryDbBoardings) so
  // we only need the explicit 'Unknown' check here.
  for (const b of dbBoardings.filter(b => b.dog_name === 'Unknown')) {
    console.log('[IntegCheck] ⚠️  Unknown dog in DB: external_id=%s', b.external_id);
    issues.push(`Unknown dog name in DB: ${b.external_id ?? '(no external_id)'}`);
  }

  const passed = issues.length === 0;
  console.log('[IntegCheck] Result: %s (%d issue(s))', passed ? 'PASS ✅' : 'FAIL ⚠️', issues.length);
  return { passed, issues };
}

/**
 * Today's DC/PG visits, compared both ways (#387): each visit on the schedule must be in the database,
 * and each current database row must be on the schedule. "Today" is San Francisco's date; a DOM
 * visit's day is its data-ts read as a site clock value (its UTC date). A DOM visit is keyed by its
 * ID and day, since a recurring visit keeps one ID across days.
 *
 * @param {Array<{id: string, dayTs: number, title: string, petName?: string}>} domDaytime
 * @param {Array<{external_id: string, title: string, petName?: string}>} dbDaytime  current DC/PG rows for today
 * @param {string} todayStr  YYYY-MM-DD, San Francisco
 * @returns {{ passed: boolean, issues: string[], domCount: number, dbCount: number }}
 */
export function compareDaytimeResults(domDaytime, dbDaytime, todayStr) {
  const issues = [];
  const dayOf = (ts) => (ts > 0 ? new Date(ts * 1000).toISOString().slice(0, 10) : null);
  const todayDom = domDaytime.filter(a => dayOf(a.dayTs) === todayStr);
  const label = (pet, title) => (pet ? `${pet} — ${title}` : title);

  const dbIds = new Set(dbDaytime.map(a => a.external_id));
  for (const appt of todayDom) {
    if (!dbIds.has(appt.id)) {
      console.log('[IntegCheck] ⚠️  Daytime missing from DB: %s ("%s")', appt.id, label(appt.petName, appt.title));
      issues.push(`Daytime missing from DB: ${label(appt.petName, appt.title)} (${appt.id})`);
    }
  }

  // The other way: only against a page that shows today's visits (an empty column is its own issue)
  if (todayDom.length > 0) {
    const domIds = new Set(todayDom.map(a => a.id));
    for (const row of dbDaytime) {
      if (!domIds.has(row.external_id)) {
        console.log('[IntegCheck] ⚠️  Daytime in DB but not on the schedule: %s ("%s")', row.external_id, label(row.petName, row.title));
        issues.push(`In the database but not on the schedule: ${label(row.petName, row.title)} (${row.external_id})`);
      }
    }
  } else if (dbDaytime.length > 0) {
    issues.push(`The schedule shows no daytime visits today, but the database has ${dbDaytime.length}`);
  }

  const passed = issues.length === 0;
  console.log(
    '[IntegCheck] Daytime result: %s — DOM today: %d, DB today: %d, issues: %d',
    passed ? 'PASS ✅' : 'FAIL ⚠️',
    todayDom.length,
    dbDaytime.length,
    issues.length,
  );
  return { passed, issues, domCount: todayDom.length, dbCount: dbDaytime.length };
}

// ---------------------------------------------------------------------------
// Step 6: alert Kate (Telegram, REQ-652)
// ---------------------------------------------------------------------------

/** Returns true when the alert was delivered. supabase may be null (startup crash): the log is then skipped. */
async function sendAlertMessage(message, supabase = null) {
  console.log('[IntegCheck] Sending alert (%d chars)', message.length);
  return alertAndLog(supabase, 'integration-check', message);
}

/**
 * Send the report when it's needed and return the run's exit code (REQ-620, REQ-652):
 * 0 when no report was needed or it was delivered (data issues are the report's content, not a job
 * failure), 1 when it was needed but not delivered.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient|null} supabase
 * @param {string} message
 * @param {boolean} needed - false only for a passing run 2 or 3 of the day
 * @returns {Promise<0|1>}
 */
export async function sendReport(supabase, message, needed) {
  if (!needed) {
    console.log('[IntegCheck] Check passed on run 2/3 — no report (no news is good news)');
    return 0;
  }
  return exitCodeAfterAlert(await sendAlertMessage(message, supabase));
}

/**
 * The compare's report (Step 5): its text, the issue count, and whether it must be sent. A passing
 * run 2 or 3 needs no report (no news is good news); run 1, a manual run, or any issue does (#422:
 * main records the run with these values).
 * @param {{ today: string, boardingPassed: boolean, boardingIssues: string[], daytimePassed: boolean,
 *   daytimeIssues: string[], boardingCount: number, domCount: number, dbCount: number, alwaysSend: boolean }} c
 * @returns {{ message: string, passed: boolean, issues: number, needed: boolean }}
 */
export function buildReport({ today, boardingPassed, boardingIssues, daytimePassed, daytimeIssues, boardingCount, domCount, dbCount, alwaysSend }) {
  const passed = boardingPassed && daytimePassed;
  let message;
  if (passed) {
    message = [
      `✅ Integration check passed (${today})`,
      `Boarding: ${boardingCount} in DB — all match schedule`,
      `Daytime today: ${domCount} on schedule, ${dbCount} in DB — all good`,
    ].join('\n');
  } else {
    const lines = [`⚠️ Integration check found issues (${today})`];
    if (boardingIssues.length > 0) {
      lines.push('Boarding:', ...boardingIssues.map(i => `• ${i}`));
    }
    if (daytimeIssues.length > 0) {
      lines.push('Daytime:', ...daytimeIssues.map(i => `• ${i}`));
    }
    message = lines.join('\n');
  }
  return { message, passed, issues: boardingIssues.length + daytimeIssues.length, needed: alwaysSend || !passed };
}

/**
 * Send the compare's report when needed, then record the run's outcome in cron_health
 * 'integration-check' (#422), so `check:daily` sees a passing run 2 or 3 that sent nothing.
 * success = the report wasn't needed or was delivered; failure = needed and not delivered.
 * result: { passed, issues, reported } (reported = a report was needed).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} message
 * @param {{ passed: boolean, issues: number, needed: boolean }} run
 * @returns {Promise<0|1>} the run's exit code (as sendReport)
 */
export async function reportAndRecord(supabase, message, { passed, issues, needed }) {
  const code = await sendReport(supabase, message, needed);
  const status = code === 0 ? 'success' : 'failure';
  const error = code === 0 ? null : 'Integration Check report not delivered';
  await writeCronHealth(supabase, 'integration-check', status, { passed, issues, reported: needed }, error);
  return code;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log('[IntegCheck] === Integration check starting ===');

  const today = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' }); // San Francisco's date in the report (#387)

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    const msg = `⚠️ Integration check crashed at startup (${today}): ${err.message}`;
    console.error('[IntegCheck]', msg);
    await sendAlertMessage(msg);
    process.exit(1);
  }

  // Step 0: Sync-before-compare
  // Run schedule sync + drain detail queue so any bookings made since the midnight
  // cron are in the DB before we compare. Non-fatal — if sync fails for any reason
  // (session expired, network error, missing credentials), we log and continue.
  // The check will run against whatever is currently in the DB.
  //
  // runDetailSync is called with runResetStuck:false after the first iteration —
  // resetStuck is called once manually to avoid redundant DB queries in the loop.
  console.log('[IntegCheck] Step 0: running sync-before-compare');
  try {
    const scheduleResult = await runScheduleSync(supabase);
    console.log(
      '[IntegCheck] Step 0 schedule: action=%s pagesScanned=%d queued=%d queueDepth=%d failedEnqueues=%d',
      scheduleResult.action,
      scheduleResult.pagesScanned,
      scheduleResult.queued,
      scheduleResult.queueDepth,
      scheduleResult.failedEnqueues ?? 0,
    );

    if (['ok', 'enqueue_failed', 'session_cleared'].includes(scheduleResult.action)) {
      // Drain the detail queue. Reset stuck items once before the loop, then skip
      // on subsequent iterations to avoid 20 redundant DB queries (Gap 3 fix).
      const MAX_DETAIL_ITERATIONS = 20;
      await resetStuck(supabase);
      // drainDetailQueue sends one alert for the run's unreadable booking pages, even if an item throws (#344)
      const detailResults = await drainDetailQueue(supabase, {
        maxItems: MAX_DETAIL_ITERATIONS,
        onItem: (detailResult, i) => console.log(
          '[IntegCheck] Step 0 detail [%d/%d]: action=%s queueDepth=%d',
          i + 1,
          MAX_DETAIL_ITERATIONS,
          detailResult.action,
          detailResult.queueDepth ?? 0,
        ),
      });
      if (detailResults.length === MAX_DETAIL_ITERATIONS && !DRAIN_STOP_ACTIONS.includes(detailResults.at(-1).action)) {
        console.warn('[IntegCheck] ⚠️ Step 0 detail: hit %d-iteration cap without reaching idle — queue may still have items', MAX_DETAIL_ITERATIONS);
      }
      console.log('[IntegCheck] Step 0 done: %d detail iteration(s)', detailResults.length);
    }
  } catch (step0Err) {
    // A 429/403 from the booking site tripped the breaker, which alerted Kate: no browser page load
    // on top, and no second message (#324)
    if (step0Err.name === 'SiteThrottled') {
      console.error('[IntegCheck] Step 0 stopped: %s. Skipping the schedule check.', step0Err.message);
      process.exit(0);
    }
    console.error('[IntegCheck] Step 0 error (continuing to check): %s', step0Err.message);
  }

  // Step 1: Session
  const session = await loadSession(supabase);
  if (session?.blocked) {
    // The breaker alerted when it tripped and ops-watch reports it daily; don't repeat it here
    console.log('[IntegCheck] Booking site blocked: skipping the schedule check (no request made)');
    process.exit(0);
  }
  const cookieString = session?.cookies;
  if (!cookieString) {
    const msg = `⚠️ Integration check skipped (${today})\nNo valid session cached. Run cron-auth first.`;
    console.log('[IntegCheck]', msg);
    process.exit(await sendReport(supabase, msg, true));
  }

  // Step 2: Playwright
  let boardingAppointments, daytimeAppointments;
  try {
    ({ boardingAppointments, daytimeAppointments } = await scrapeWithPlaywright(cookieString));
  } catch (err) {
    if (err instanceof PageThrottled) process.exit(await stopOnThrottle(supabase, err));
    const msg = `⚠️ Integration check failed (${today})\nPlaywright error: ${err.message}`;
    console.error('[IntegCheck]', msg);
    await sendAlertMessage(msg, supabase);
    process.exit(1);
  }

  // Step 3: DB — boarding + daytime in parallel. One San Francisco date for the whole daytime check.
  const daytimeDate = siteToday();
  const [dbBoardings, dbDaytime] = await Promise.all([
    queryDbBoardings(supabase),
    queryDbDaytimeAppointments(supabase, daytimeDate),
  ]);

  // Step 4: Compare
  const { passed: boardingPassed, issues: boardingIssues } = compareResults(boardingAppointments, dbBoardings);
  const { passed: daytimePassed, issues: daytimeIssues, domCount, dbCount } = compareDaytimeResults(daytimeAppointments, dbDaytime, daytimeDate);

  // Step 5: Report
  const { message, passed, issues, needed } = buildReport({
    today, boardingPassed, boardingIssues, daytimePassed, daytimeIssues, boardingCount: dbBoardings.length, domCount, dbCount, alwaysSend,
  });

  console.log('[IntegCheck] === Final report ===\n%s', message);
  const code = await reportAndRecord(supabase, message, { passed, issues, needed });
  console.log('[IntegCheck] === Done === (%d issue(s), exit %d)', issues, code);
  process.exit(code);
}

// Only run main() when executed directly — not when imported by tests.
if (process.argv[1]?.endsWith('integration-check.js')) {
  main().catch(err => {
    console.error('[IntegCheck] Unhandled error:', err.message, err.stack);
    process.exit(1);
  });
}
