/**
 * syncRunner — shared schedule-scan and detail-processing logic.
 *
 * This module extracts the core sync operations from the Vercel cron handler
 * wrappers so they can be called from multiple entry points:
 *   - api/cron-schedule.js  — Vercel cron (thin wrapper)
 *   - api/cron-detail.js    — Vercel cron (thin wrapper)
 *   - scripts/integration-check.js — Step 0 sync-before-compare
 *
 * DESIGN RULES (do not violate):
 *   - Both runners accept `supabase` as a parameter. They never instantiate
 *     their own client. The caller controls the key scope (must be service role).
 *   - Neither runner calls writeCronHealth. Health tracking is the Vercel
 *     handler's responsibility. Calling it from integration-check would
 *     overwrite the midnight cron's health record.
 *   - Non-boarding title patterns come from SCRAPER_CONFIG.nonBoardingPatterns
 *     (config.js). integration-check.js imports the same constant so all
 *     execution paths use a single definition.
 *
 * SESSION (#324): both runners read the stored session with getSiteSession and never log in.
 *   While the breaker is tripped they return action 'site_blocked' before touching the site or
 *   the queue; with no session they return 'session_failed'.
 *
 * SIDE EFFECT — setSession:
 *   runScheduleSync calls setSession(cookies, { supabase }) on the auth module, which sets
 *   module-level state used by authenticatedFetch. This is intentional and safe
 *   in a single-process Node.js context (no concurrency). Be aware that any
 *   subsequent authenticatedFetch calls in the same process will use these
 *   cookies. In Vercel serverless each invocation is isolated, so no conflict.
 *
 * CURSOR ADVANCE SIDE EFFECT:
 *   runScheduleSync advances schedule_cursor_date in sync_settings every call.
 *   When called from the integration check (3×/day), the cursor advances 3
 *   extra times beyond the midnight cron. The cursor cycles over 8 weeks so
 *   this is functionally harmless, but the cursor no longer cleanly represents
 *   "how far the midnight cron has advanced." Acceptable tradeoff.
 *
 * ENQUEUE IDEMPOTENCY:
 *   enqueue() silently skips items already pending, processing, or done.
 *   It is safe to call runScheduleSync on a schedule that was already scanned
 *   tonight — duplicate external_ids will be skipped without error.
 *
 * @requirements REQ-109
 */

import { setSession } from './auth.js';
import { authenticatedFetch, SiteThrottled } from './auth.js';
import { getSiteSession, clearSiteSession } from './siteAccess.js';
import { SCRAPER_CONFIG } from './config.js';
import { applyDetailFilters } from './appointmentFilter.js';
import { readSettingsRow } from './syncSettingsRow.js';
import { enqueue, requeueForRestore, dequeueOne, markDone, markFailed, resetStuck as resetStuckItems, getQueueDepth } from './syncQueue.js';
import { parseDaytimeSchedulePageDetailed, judgedDates, wasRedirected, saveDaytimePage } from './daytimeSchedule.js';
import { fetchAppointmentDetails, nameFromTitle } from './extraction.js';
import { mapAndSaveAppointment } from './mapping.js';
import { fetchAndStoreBoardingForm, formJobPetMatches } from './forms.js';
import { DetailRedirected } from './redirects.js';
import { alertAndLog } from '../alertKate.js';
import { reconcileArchivedAppointments, restoreArchivedBooking, sweepPastRequests } from './reconcile.js';
import { applyBookingStatus, applyCalendarStatuses, startedRequests, payChanges } from './bookingStatus.js';
import { siteDate, siteNow, siteMidnight, formatSiteDate } from '../../utils/siteClock.js';
import { countsForPay } from '../../utils/bookingStatus.js';

const BASE_URL = process.env.VITE_EXTERNAL_SITE_URL || 'https://agirlandyourdog.com';
const CURSOR_WINDOW_WEEKS = 8;

// ---------------------------------------------------------------------------
// Schedule helpers (previously private in cron-schedule.js)
// ---------------------------------------------------------------------------

/**
 * Build the schedule URL for a specific week start date.
 * /schedule/days-7/YYYY/M/D
 *
 * @param {Date} date
 * @returns {string}
 */
export function buildWeekUrl(date) {
  const y = date.getFullYear(); // real-moment: the cursor is a local calendar date, not a booking time
  const m = date.getMonth() + 1; // real-moment: the cursor is a local calendar date, not a booking time
  const d = date.getDate(); // real-moment: the cursor is a local calendar date, not a booking time
  return `${BASE_URL}/schedule/days-7/${y}/${m}/${d}`;
}

/**
 * Advance the cursor by 7 days.
 * Wraps back to today when the cursor would exceed today + CURSOR_WINDOW_WEEKS weeks.
 *
 * @param {Date} cursor
 * @returns {Date}
 */
export function advanceCursor(cursor) {
  const maxDate = new Date();
  maxDate.setDate(maxDate.getDate() + CURSOR_WINDOW_WEEKS * 7); // real-moment: the cursor is a local calendar date, not a booking time

  const next = new Date(cursor);
  next.setDate(next.getDate() + 7); // real-moment: the cursor is a local calendar date, not a booking time

  return next > maxDate ? new Date() : next;
}

/**
 * Fetch one schedule page: its HTML, whether the fetch was redirected (#387: a redirected page judges
 * no daytime row) and when it was fetched (the daytime save compares reads by this time).
 * Throws with message 'SESSION_EXPIRED' if the site serves a login page.
 *
 * @param {Date} date
 * @returns {Promise<{ html: string, redirected: boolean, fetchedAt: string }>}
 */
async function fetchScheduleHtml(date) {
  const url = buildWeekUrl(date);
  console.log(`[SyncRunner:Schedule] Fetching ${date.toDateString()} — url: ${url}`); // real-moment: the cursor is a local calendar date, not a booking time
  const fetchedAt = new Date().toISOString();
  const response = await authenticatedFetch(url);
  if (!response.ok) throw new Error(`Schedule fetch failed: ${response.status}`);
  const html = await response.text();
  if (html.includes('login') && html.includes('password')) {
    throw new Error('SESSION_EXPIRED');
  }
  const redirected = wasRedirected(response, url, date);
  if (redirected) console.warn(`[SyncRunner:Schedule] ⚠️ ${url} was redirected to ${response.url || 'another page'}: its daytime rows judge nothing`);
  return { html, redirected, fetchedAt };
}

/**
 * Extract appointment links from schedule page HTML using regex.
 * No DOMParser required — safe for Node.js runtime.
 *
 * Returns objects with: { id, url, timestamp, petName, clientName, time, title, petIds }
 *
 * @param {string} html
 * @returns {Array<Object>}
 */
export function parseScheduleHtml(html) {
  const results = [];
  const seen = new Set();

  const blockRe = /<a\b([^>]+href="[^"]*\/schedule\/a\/[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = blockRe.exec(html)) !== null) {
    const attrs = m[1];
    const inner = m[2];

    const hrefMatch = attrs.match(/href="([^"]+)"/);
    if (!hrefMatch) continue;

    const href = hrefMatch[1];
    const urlMatch = href.match(/\/schedule\/a\/([^/]+)\/(\d+)/);
    if (!urlMatch) continue;

    const id = urlMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);

    const pick = (cls) => {
      const r = inner.match(new RegExp(`class="[^"]*${cls}[^"]*"[^>]*>([^<]*)<`));
      return r ? r[1].trim() : '';
    };

    const petIds = [];
    const petIdRe = /data-pet="([^"]+)"/g;
    let petMatch;
    while ((petMatch = petIdRe.exec(inner)) !== null) {
      petIds.push(petMatch[1]);
    }

    const fullUrl = href.startsWith('http') ? href : `${BASE_URL}${href}`;
    results.push({
      id,
      url: fullUrl,
      timestamp: urlMatch[2],
      petName: pick('event-pet'),
      clientName: pick('event-client'),
      time: pick('day-event-time'),
      title: pick('day-event-title'),
      petIds,
    });
  }

  return results;
}

/**
 * Read the current cursor date from sync_settings.
 * Returns today if not set.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @returns {Promise<Date>}
 */
async function getCursorDate(supabase) {
  const data = await readSettingsRow(supabase, 'schedule_cursor_date');
  if (data?.schedule_cursor_date) {
    const [y, mo, d] = data.schedule_cursor_date.split('-').map(Number);
    return new Date(y, mo - 1, d); // real-moment: the cursor is a local calendar date, not a booking time
  }
  return new Date();
}

/**
 * A local calendar date as YYYY-MM-DD (the cursor is a local date, not a UTC instant).
 *
 * @param {Date} date
 * @returns {string}
 */
function toLocalIsoDate(date) {
  const y = date.getFullYear(); // real-moment: the cursor is a local calendar date, not a booking time
  const m = String(date.getMonth() + 1).padStart(2, '0'); // real-moment: the cursor is a local calendar date, not a booking time
  const d = String(date.getDate()).padStart(2, '0'); // real-moment: the cursor is a local calendar date, not a booking time
  return `${y}-${m}-${d}`;
}

/**
 * An error's text for the queue, first 200 characters. A thrown non-Error (a string,
 * a Supabase error object) still yields text, so the item is marked failed, not left stuck.
 *
 * @param {unknown} err
 * @returns {string}
 */
function errorText(err) {
  return String(err?.message ?? err).slice(0, 200);
}

/**
 * Persist the cursor date in sync_settings.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Date} date
 */
async function saveCursorDate(supabase, date) {
  const isoDate = toLocalIsoDate(date);
  const existing = await readSettingsRow(supabase, 'id');

  const { error } = existing
    ? await supabase.from('sync_settings').update({ schedule_cursor_date: isoDate }).eq('id', existing.id)
    : await supabase.from('sync_settings').insert({ schedule_cursor_date: isoDate });
  if (error) throw new Error(`sync_settings cursor write failed: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Exported runners
// ---------------------------------------------------------------------------

/**
 * Scan schedule pages, enqueue boarding candidates, and upsert daytime events.
 *
 * Fetches three pages per call (current week, next week, cursor week) and
 * advances the rotating cursor. Handles SESSION_EXPIRED by clearing the
 * cached session and returning early with action='session_cleared'.
 *
 * Does NOT call writeCronHealth — callers are responsible for health tracking.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 *   Must use the service role key — reads the session from site_access.
 * @returns {Promise<{
 *   action: 'ok'|'enqueue_failed'|'session_failed'|'session_cleared'|'site_blocked',
 *   reason?: string, failedEnqueues?: number, failedEnqueueIds?: string[],
 *   pagesScanned: number,
 *   found: number,
 *   skipped: number,
 *   queued: number,
 *   daytimeUpserted: number,
 *   daytimeErrors: number,
 *   daytimeGone: number,
 *   daytimeHeld: string[],
 *   daytimeUnjudged: number,
 *   cursorAdvancedTo: string,
 *   queueDepth: number,
 *   error?: string,
 * }>}
 */
export async function runScheduleSync(supabase, { reconcile = false, now = new Date() } = {}) {
  console.log('[SyncRunner:Schedule] Starting schedule sync');
  const startedAt = Date.now();

  let cookies;
  try {
    cookies = await getSiteSession(supabase);
  } catch (sessionErr) {
    const empty = { pagesScanned: 0, found: 0, skipped: 0, queued: 0, daytimeUpserted: 0, daytimeErrors: 0, cursorAdvancedTo: '', queueDepth: 0 };
    if (sessionErr.code === 'SITE_BLOCKED') {
      console.log('[SyncRunner:Schedule] ⛔ Booking site blocked: not scanning');
      return { action: 'site_blocked', ...empty };
    }
    console.error('[SyncRunner:Schedule] ❌ Could not obtain session:', sessionErr.message);
    return { action: 'session_failed', error: sessionErr.message, ...empty };
  }

  // Sets module-level state in auth.js used by authenticatedFetch (intentional — see module JSDoc).
  setSession(cookies, { supabase });

  const cursorDate = await getCursorDate(supabase);
  const today = new Date();
  console.log(`[SyncRunner:Schedule] 📅 Cursor: ${cursorDate.toDateString()}`); // real-moment: the cursor is a local calendar date, not a booking time

  const stats = { pagesScanned: 0, found: 0, skipped: 0, queued: 0, requeuedEdited: 0, urlChangesIgnored: 0, daytimeUpserted: 0, daytimeErrors: 0, daytimeGone: 0, daytimeHeld: [], daytimeUnjudged: 0 };
  const failedEnqueueIds = [];

  const datesToFetch = [today];
  const nextWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
  datesToFetch.push(nextWeek);

  const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const sameAsToday    = Math.abs(cursorDate - today)    < ONE_WEEK_MS;
  const sameAsNextWeek = Math.abs(cursorDate - nextWeek) < ONE_WEEK_MS;
  if (!sameAsToday && !sameAsNextWeek) datesToFetch.push(cursorDate);

  const seenIds = new Set();
  const appointments = [];
  const allDaytimeAppts = [];
  const daytimePages = [];
  const pageCounts = [];

  for (const date of datesToFetch) {
    let html;
    let redirected;
    let fetchedAt;
    try {
      ({ html, redirected, fetchedAt } = await fetchScheduleHtml(date));
    } catch (err) {
      if (err.message === 'SESSION_EXPIRED') {
        console.log('[SyncRunner:Schedule] 🔒 SESSION_EXPIRED detected — clearing cached session');
        await clearSiteSession(supabase);
        return { action: 'session_cleared', reason: 'session_expired', pagesScanned: stats.pagesScanned, found: 0, skipped: 0, queued: 0, daytimeUpserted: 0, daytimeErrors: 0, cursorAdvancedTo: '', queueDepth: 0 };
      }
      throw err;
    }

    const parsed = parseScheduleHtml(html);
    pageCounts.push(parsed.length);
    stats.pagesScanned++;
    console.log(`[SyncRunner:Schedule] 📋 ${parsed.length} appointments on ${date.toDateString()}`); // real-moment: the cursor is a local calendar date, not a booking time

    for (const appt of parsed) {
      if (seenIds.has(appt.id)) continue;
      seenIds.add(appt.id);
      appointments.push(appt);
    }

    const { rows: daytimeAppts, skipped: daytimeSkipped } = parseDaytimeSchedulePageDetailed(html);
    const judged = judgedDates({ rows: daytimeAppts, skipped: daytimeSkipped, redirected, pageDate: date });
    console.log(`[SyncRunner:Schedule] 🏃 ${daytimeAppts.length} daytime events on ${date.toDateString()}; judges ${judged.join(', ') || 'no date'}`); // real-moment: the cursor is a local calendar date, not a booking time
    allDaytimeAppts.push(...daytimeAppts);
    daytimePages.push({ rows: daytimeAppts, judged, fetchedAt });
    if (redirected || daytimeSkipped > 0) stats.daytimeUnjudged++;
  }

  stats.found = appointments.length;
  // An empty schedule across every page is a broken page or a layout change, never a real
  // week: fail the run before queueing, the daytime upsert or the cursor (#324)
  if (stats.found === 0) {
    throw new Error(`The schedule showed 0 appointments across ${stats.pagesScanned} page(s)`);
  }

  for (const appt of appointments) {
    const titleLower = (appt.title || '').toLowerCase().trim();
    const matchedPattern = SCRAPER_CONFIG.nonBoardingPatterns.find(re => re.test(titleLower));

    if (matchedPattern) {
      console.log(`[SyncRunner:Schedule] ⏭️ SKIP ${appt.id} title="${appt.title}" — matched nonBoardingPatterns ${matchedPattern}`);
      stats.skipped++;
      continue;
    }

    console.log(`[SyncRunner:Schedule] 📥 ENQUEUE ${appt.id} title="${appt.title}"`);
    try {
      const outcome = await enqueue(supabase, {
        external_id: appt.id,
        source_url: appt.url,
        title: appt.title || appt.petName || '',
        // A cross-check only: the booking's own page gives each pet its ID (#344)
        meta: appt.petIds?.length ? { schedule_pet_ids: appt.petIds } : {},
      });
      stats.queued++;
      if (outcome === 'requeued_edited') stats.requeuedEdited++;
      if (outcome === 'url_change_ignored') stats.urlChangesIgnored++;
    } catch (err) {
      console.error(`[SyncRunner:Schedule] ⚠️ Enqueue failed for ${appt.id}: ${err.message}`);
      failedEnqueueIds.push(appt.id);
    }
  }

  console.log(`[SyncRunner:Schedule] 🐕 ${stats.found} found, ${stats.skipped} skipped, ${stats.queued} queued (${stats.requeuedEdited} re-queued as edited, ${stats.urlChangesIgnored} URL changes ignored on skipped items)`);

  // One save per page (#387): each page's visits, and the judged days' visits it no longer shows marked gone
  for (const page of daytimePages) {
    const saved = await saveDaytimePage(supabase, page);
    stats.daytimeUpserted += saved.upserted;
    stats.daytimeGone += saved.marked;
    stats.daytimeErrors += saved.errors;
    stats.daytimeHeld.push(...saved.held);
  }
  console.log(`[SyncRunner:Schedule] 📊 Daytime saved: ${stats.daytimeUpserted}, marked gone: ${stats.daytimeGone}, held: ${stats.daytimeHeld.join(', ') || 'none'}, errors: ${stats.daytimeErrors}`);

  // Only the nightly cron reconciles; the Integration Check's scans stay check-only (#316)
  let reconcileResult;
  if (reconcile) {
    // The calendar's status codes first, then the pages reconcile opens, then the past-request sweep (#399)
    const calendar = await applyCalendarCodes(supabase, allDaytimeAppts);
    reconcileResult = await reconcileScheduleWindow(supabase, { seenIds, appointments, pageDates: [today, nextWeek], pageCounts });
    let sweep;
    let throttled = null;
    try {
      sweep = await sweepPastRequests(supabase, {
        seenIds, openedIds: new Set(reconcileResult.opened), now, deadline: startedAt + SWEEP_BUDGET_MS,
      });
    } catch (err) {
      // Reconcile may already have cancelled bookings: say so before the error ends the run
      throttled = err;
      const why = err instanceof SiteThrottled ? `the booking site answered ${err.status}` : `it failed (${errorText(err)})`;
      sweep = { opened: [], changes: [], cancelled: [], backlog: 0, stopped: `Past-request check stopped: ${why}; the run ended`, errors: 0 };
    }
    reconcileResult.status = await statusReport(supabase, { calendar, reconcile: reconcileResult, sweep, now });
    reconcileResult.alertDelivered = await alertReconcile(supabase, reconcileResult);
    if (throttled) throw throttled;
  }

  const nextCursor = advanceCursor(cursorDate);
  await saveCursorDate(supabase, nextCursor);
  const wrapped = nextCursor <= today;
  console.log(wrapped
    ? '[SyncRunner:Schedule] 🔄 Cursor wrapped back to today'
    : `[SyncRunner:Schedule] ➡️ Cursor: ${cursorDate.toDateString()} → ${nextCursor.toDateString()}` // real-moment: the cursor is a local calendar date, not a booking time
  );

  const queueDepth = await getQueueDepth(supabase);
  console.log(`[SyncRunner:Schedule] 📊 Queue depth after scan: ${queueDepth} pending`);

  // A failed enqueue makes the run red (#275), but the cursor still moves: the cursor cycles in
  // about 2 days at 4 scans a day, and one item that always fails mustn't freeze it.
  const failed = failedEnqueueIds.length > 0
    ? { failedEnqueues: failedEnqueueIds.length, failedEnqueueIds: failedEnqueueIds.slice(0, 5) }
    : {};
  return {
    action: failedEnqueueIds.length > 0 ? 'enqueue_failed' : 'ok',
    ...failed,
    pagesScanned: stats.pagesScanned,
    found: stats.found,
    skipped: stats.skipped,
    queued: stats.queued,
    requeuedEdited: stats.requeuedEdited,
    urlChangesIgnored: stats.urlChangesIgnored,
    daytimeUpserted: stats.daytimeUpserted,
    daytimeErrors: stats.daytimeErrors,
    daytimeGone: stats.daytimeGone,
    daytimeHeld: stats.daytimeHeld,
    daytimeUnjudged: stats.daytimeUnjudged,
    cursorAdvancedTo: toLocalIsoDate(nextCursor),
    queueDepth,
    ...(reconcileResult ? { reconcile: reconcileResult } : {}),
  };
}

// ---------------------------------------------------------------------------
// Removed bookings (#316)
// ---------------------------------------------------------------------------

/** The job name on the nightly removed-bookings alert (ops-watch ALERT_JOBS). */
export const RECONCILE_ALERT_JOB = 'sync-reconcile';

/**
 * San Francisco's date from which the nightly check cancels; before it, it only reports (Kate, Q5:
 * the first night after the deploy is report-only).
 */
export const RECONCILE_LIVE_FROM = '2026-10-28';

const DAY_MS = 24 * 60 * 60 * 1000;

// The Sunday of the week a page date falls in, as a site clock midnight (a week page is Sunday–Saturday)
function sundayOf(date) {
  const sunday = new Date(siteMidnight(date));
  sunday.setUTCDate(sunday.getUTCDate() - sunday.getUTCDay());
  return sunday;
}

/**
 * After the nightly scan: cancel the bookings that are gone from the two weeks just read, and re-read
 * the cancelled ones seen on the site again (#316). The window is exactly the two pages read (this
 * week and next, Sunday to Saturday), as site clock values (ADR-009). A stay that ended on the window's
 * Sunday isn't checked: its last day may not be listed. A booking seen on any page read tonight, the
 * cursor week included, is never a candidate. Throws only SiteThrottled.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{ seenIds: Set<string>, appointments: Array<{id: string, url: string, title?: string}>,
 *   pageDates: Date[], pageCounts: number[], now?: Date }} scan
 */
export async function reconcileScheduleWindow(supabase, { seenIds, appointments, pageDates, pageCounts, now = new Date() }) {
  const reportOnly = siteDate(siteNow(now)) < RECONCILE_LIVE_FROM;
  const out = { mode: reportOnly ? 'report_only' : 'live', candidates: 0, present: [], gone: [], archived: 0, restores: [], skipped: null, errors: 0, opened: [], statusChanges: [] };

  let archivedSeen = [];
  try {
    const { data, error } = await supabase
      .from('sync_appointments')
      .select('external_id')
      .eq('sync_status', 'archived')
      .in('external_id', [...seenIds]);
    // Stryker disable next-line ConditionalExpression: on an error Supabase's data is null, so .map throws into the same catch
    if (error) throw error;
    archivedSeen = data.map((row) => row.external_id);
  } catch (err) {
    console.error(`[SyncRunner:Reconcile] ❌ Couldn't look up cancelled bookings seen again: ${errorText(err)}`);
    out.errors++;
  }
  for (const id of archivedSeen) {
    const appt = appointments.find((a) => a.id === id);
    try {
      // Listed only when it's really queued: not while in flight, nor when blocked at this URL
      const outcome = reportOnly ? 'report_only'
        : await requeueForRestore(supabase, { external_id: id, source_url: appt.url, title: appt.title || '' });
      if (outcome !== 'in_flight' && outcome !== 'blocked') out.restores.push(id);
    } catch (err) {
      console.error(`[SyncRunner:Reconcile] ❌ Couldn't queue ${id} to check it's back: ${errorText(err)}`);
      out.errors++;
    }
  }

  if (pageCounts[0] === 0 || pageCounts[1] === 0) {
    out.skipped = "Not checked: this week's or next week's page showed no bookings";
    return out;
  }
  const sunday = sundayOf(pageDates[0]);
  if (sundayOf(pageDates[1]).getTime() - sunday.getTime() !== 7 * DAY_MS) {
    out.skipped = "Not checked: this week's and next week's pages weren't consecutive weeks";
    return out;
  }
  const checkOutFrom = new Date(sunday.getTime() + DAY_MS);
  const checkInBefore = new Date(sunday.getTime() + 14 * DAY_MS);
  console.log(`[SyncRunner:Reconcile] Window: check-out from ${checkOutFrom.toISOString()}, check-in before ${checkInBefore.toISOString()} (${out.mode})`);

  const result = await reconcileArchivedAppointments(supabase, seenIds, checkOutFrom, checkInBefore, { reportOnly });
  return {
    ...out,
    candidates: result.candidates,
    present: result.present,
    gone: result.gone,
    archived: result.archived,
    skipped: result.skipped,
    errors: out.errors + result.errors,
    opened: result.opened,
    statusChanges: result.statusChanges,
  };
}

/**
 * The sweep opens no more pages once the nightly run has used this long (#399). The run may take
 * 300 s (vercel.json, as Fluid compute's default): the scan takes ~25 s and reconcile up to ~85 s,
 * so this leaves room for the sweep and the alert.
 */
export const SWEEP_BUDGET_MS = 180_000;

// The calendar codes from tonight's pages. A failure is reported, never fatal: the scan's own work stands.
export async function applyCalendarCodes(supabase, daytimeRows) {
  try {
    return await applyCalendarStatuses(supabase, daytimeRows);
  } catch (err) {
    console.error(`[SyncRunner:Status] ❌ Calendar status codes not applied: ${errorText(err)}`);
    return { changes: [], conflicts: [], unknown: [], guard: null, error: errorText(err) };
  }
}

/** How far back the nightly alert reads changes made by detail reads (the detail crons run after it). */
export const DETAIL_CHANGES_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Status changes made by detail reads (detail crons, the Integration Check's drain) since the last
 * nightly run, so the alert names them too (#399). Each is marked live if its boarding isn't cancelled.
 */
export async function recentDetailChanges(supabase, now = new Date()) {
  const since = new Date(now.getTime() - DETAIL_CHANGES_WINDOW_MS).toISOString();
  const { data, error } = await supabase
    .from('booking_status_changes')
    .select('external_id, boarding_id, old_status, new_status, source, site_value, seen_at')
    .eq('source', 'detail')
    .gte('seen_at', since);
  if (error) throw new Error(`recent detail status changes couldn't be read: ${error.message}`);
  if (data.length === 0) return [];
  const { data: rows, error: bErr } = await supabase
    .from('boardings')
    .select('id, cancelled_at')
    .in('id', [...new Set(data.map((c) => c.boarding_id))]);
  if (bErr) throw new Error(`recent detail status changes couldn't be read: ${bErr.message}`);
  const cancelled = new Set(rows.filter((b) => b.cancelled_at).map((b) => b.id));
  return data.map((c) => ({ ...c, live: c.boarding_id != null && !cancelled.has(c.boarding_id) }));
}

/**
 * Everything #399 learned tonight, for the alert and the health row: every change, unknown statuses
 * (calendar code or page text), code conflicts, the mass-change guard, the sweep, and requests that
 * have started but are still Requested.
 */
export async function statusReport(supabase, { calendar, reconcile, sweep, now }) {
  let errors = calendar.error ? 1 : 0;
  let detail = [];
  try {
    detail = await recentDetailChanges(supabase, now);
  } catch (err) {
    console.error(`[SyncRunner:Status] ❌ ${errorText(err)}`);
    errors++;
  }
  const changes = [...calendar.changes, ...reconcile.statusChanges, ...sweep.changes, ...detail];
  const unknown = [
    ...calendar.unknown,
    ...[...reconcile.statusChanges, ...sweep.changes, ...detail]
      .filter((c) => c.new_status === 'unknown')
      .map((c) => ({ external_id: c.external_id, text: c.site_value })),
  ];
  let started = [];
  try {
    started = await startedRequests(supabase, now);
  } catch (err) {
    console.error(`[SyncRunner:Status] ❌ ${errorText(err)}`);
    errors++;
  }
  return { changes, conflicts: calendar.conflicts, unknown, guard: calendar.guard, started, sweep, errors };
}

const shortDate = (iso) => formatSiteDate(iso, { month: 'numeric', day: 'numeric' }) ?? '?';

/**
 * One alert per night with anything to say (Kate, 2026-10-26): each booking cancelled (or that would
 * be, the first night), each cancelled booking being re-read, live pages missing from the schedule,
 * and any stop or error. A quiet night sends nothing.
 *
 * @returns {Promise<boolean|null>} null when there was nothing to send; false when it wasn't delivered
 */
export async function alertReconcile(supabase, rec) {
  const report = rec.mode === 'report_only';
  const goneLine = (g, verb) => {
    const dogs = report ? '' : `, ${g.dogs} dog(s)`;
    const name = g.pet_name ? ` (${g.pet_name})` : '';
    return `${verb} ${g.external_id} "${g.service_type || ''}"${name}, ${shortDate(g.check_in_datetime)} → ${shortDate(g.check_out_datetime)}${dogs}: ${WHY[g.reason] ?? WHY.appointment_archived}`;
  };
  const lines = rec.gone.map((g) => goneLine(g, report ? 'Would cancel' : 'Cancelled'));
  if (rec.restores.length > 0) {
    lines.push(`${report ? 'Would re-read' : 'Re-reading'} ${rec.restores.length} cancelled booking(s) seen on the site again, to restore them: ${rec.restores.join(', ')}`);
  }
  if (rec.present.length > 0) {
    lines.push(`${rec.present.length} booking(s) missing from this week's and next week's pages, but their page still opens (not cancelled; the schedule reader may be missing bookings): ${rec.present.join(', ')}`);
  }
  if (rec.skipped) lines.push(rec.skipped);
  if (rec.errors > 0) lines.push(`${rec.errors} error(s) while checking: see the schedule cron's log`);
  if (rec.status) lines.push(...statusLines(rec.status, goneLine));
  if (lines.length === 0) return null;
  const header = report
    ? '🔎 Q Boarding sync, removed bookings (report only: nothing changed tonight)'
    : '🗑️ Q Boarding sync, removed bookings';
  return alertAndLog(supabase, RECONCILE_ALERT_JOB, `${header}\n• ${lines.join('\n• ')}`);
}

const WHY = {
  appointment_archived: 'removed on the booking site, or moved outside the next two weeks',
  declined_on_site: 'declined on the booking site',
  request_canceled_on_site: 'request canceled on the booking site',
};

// One line per booking and move, in the order they happened
function moveLines(changes) {
  const seen = new Set();
  const out = [];
  for (const c of changes) {
    const text = `${c.external_id} (${c.old_status ?? 'confirmed'} → ${c.new_status})`;
    if (!seen.has(text)) out.push(text);
    seen.add(text);
  }
  return out;
}

// Only what touches pay or the roster: every change is in booking_status_changes (#399)
function statusLines(status, goneLine) {
  const lines = [];
  const moves = payChanges(status.changes);
  const into = moveLines(moves.filter((c) => countsForPay(c.new_status)));
  const outOf = moveLines(moves.filter((c) => !countsForPay(c.new_status)));
  if (into.length > 0) lines.push(`Now counted in pay: ${into.join(', ')}`);
  if (outOf.length > 0) lines.push(`No longer counted in pay: ${outOf.join(', ')}`);
  if (status.unknown.length > 0) {
    lines.push(`Status unknown, not counted in pay until mapped: ${status.unknown.map((u) => (u.code != null
      ? `${u.external_id} (calendar code ${u.code})` : `${u.external_id} (page says "${u.text}")`)).join(', ')}`);
  }
  if (status.conflicts.length > 0) lines.push(`Two different calendar codes in one scan, status not changed: ${status.conflicts.join(', ')}`);
  if (status.guard) lines.push(`Not applied: ${status.guard.count} bookings would leave pay tonight, check the calendar parser`);
  const { sweep } = status;
  lines.push(...sweep.cancelled.map((g) => goneLine(g, 'Cancelled')));
  if (sweep.backlog > 0) lines.push(`${sweep.backlog} past request(s) wait for tomorrow's check`);
  if (sweep.stopped) lines.push(sweep.stopped);
  if (sweep.errors > 0) lines.push(`${sweep.errors} error(s) in the past-request check: see the schedule cron's log`);
  if (status.errors > 0) lines.push(`${status.errors} error(s) reading booking statuses: see the schedule cron's log`);
  for (const r of status.started) {
    const dates = `${shortDate(r.arrival)} → ${shortDate(r.departure)}`;
    lines.push(r.final
      ? `Request ${r.external_id} (${dates}) was never confirmed on the site: left out of pay. Fix it on the booking site if the dog stayed`
      : `Request ${r.external_id} (${dates}) has started but is still Requested on the site: not counted in pay until the site shows it in progress or completed`);
  }
  return lines;
}

// A 429/403 isn't the item's fault: put it back without using a retry, then stop (#324)
async function requeueAndStop(supabase, item, err) {
  console.log(`[SyncRunner:Detail] 🛑 ${err.message} — re-queuing ${item.external_id}`);
  await supabase
    .from('sync_queue')
    .update({ status: 'pending', processing_started_at: null })
    .eq('id', item.id);
  throw err;
}

/** The job name on alerts about booking pages the detail step couldn't read (ops-watch ALERT_JOBS). */
export const DETAIL_ALERT_JOB = 'sync-detail';

/**
 * One alert per run for the booking pages the detail step couldn't read (#344; Kate: one summary per
 * run). Each caller passes the `notice` of every runDetailSync call it made.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Array<string|null|undefined>} notices
 * @returns {Promise<boolean|null>} null when there was nothing to send
 */
export async function alertDetailNotices(supabase, notices) {
  const lines = notices.filter(Boolean);
  if (lines.length === 0) return null;
  return alertAndLog(supabase, DETAIL_ALERT_JOB,
    `⚠️ Q Boarding sync: ${lines.length} booking(s) to check\n• ${lines.join('\n• ')}`);
}

/** Results that end a drain: nothing left, or no usable session. */
export const DRAIN_STOP_ACTIONS = ['idle', 'session_cleared', 'session_failed', 'site_blocked'];

/**
 * Process queue items one at a time until a stop action or `maxItems`, then send the run's one alert
 * for pages that couldn't be read. The alert goes out even when an item throws (a 429 stop, a database
 * error): those items are already marked as reported, so a notice lost here would never come back (#344).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{ maxItems: number, pauseMs?: number, onItem?: (result: Object, index: number) => void }} options
 * @returns {Promise<Object[]>} each item's runDetailSync result
 */
export async function drainDetailQueue(supabase, { maxItems, pauseMs = 0, onItem = () => {} }) {
  const results = [];
  try {
    for (let i = 0; i < maxItems; i++) {
      const result = await runDetailSync(supabase, { runResetStuck: false });
      results.push(result);
      onItem(result, i);
      if (DRAIN_STOP_ACTIONS.includes(result.action)) break;
      if (pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  } finally {
    await alertDetailNotices(supabase, results.map((r) => r.notice));
  }
  return results;
}

// Whether this booking last held a real stay: a boarding under its ID, or dates on its sync row or
// in that row's previous version (a week page overwrote some rows' dates before #344).
// When that can't be read, assume it did, so Kate hears about it rather than nothing.
async function heldAStay(supabase, externalId) {
  try {
    const [boardings, syncRow] = await Promise.all([
      supabase.from('boardings').select('id').eq('external_id', externalId).limit(1),
      supabase.from('sync_appointments').select('check_in_datetime, previous_data').eq('external_id', externalId).maybeSingle(),
    ]);
    // Stryker disable next-line ConditionalExpression: on an error Supabase's data is null, so .length throws into the same catch
    if (boardings.error) throw boardings.error;
    if (syncRow.error) throw syncRow.error;
    return boardings.data.length > 0
      || Boolean(syncRow.data?.check_in_datetime)
      || Boolean(syncRow.data?.previous_data?.check_in_datetime);
  } catch (err) {
    console.error(`[SyncRunner:Detail] ⚠️ Couldn't check whether ${externalId} held a stay: ${errorText(err)}`);
    return true;
  }
}

// A restore read that didn't restore (a redirect, no dates, skipped): remember the URL, so the nightly
// scan doesn't re-read the same page every night while the booking is still listed (#316)
function withRestoreBlocked(meta, url) {
  if (!meta.restore) return meta;
  const next = { ...meta, restore_blocked: url };
  delete next.restore;
  return next;
}

// A booking page that redirected: nothing is written (#344). The item is marked `detail_redirect`, not
// `detail_skip`, because syncQueue ignores URL changes on skipped items and an edited stay's new URL
// must still be read. Kate hears once per URL about a stay that can't be read or an unknown target.
async function finishRedirected(supabase, item, err) {
  const action = err.kind === 'schedule' ? 'redirected_to_schedule' : 'redirected_elsewhere';
  console.log(`[SyncRunner:Detail] ↪️ ${item.external_id}: ${err.message}, nothing written`);
  const title = item.title || '';
  let notice = null;
  if (item.meta?.detail_redirect?.url !== item.source_url) {
    if (err.kind !== 'schedule') {
      notice = `${item.external_id} "${title}": its page redirected to ${err.location || 'nowhere'}, so it wasn't read.`;
    } else if (await heldAStay(supabase, item.external_id)) {
      notice = `${item.external_id} "${title}": its page now redirects to the schedule (stay moved or cancelled?), so it can't be read. Its boarding is unchanged until checked.`;
    }
  }
  const meta = withRestoreBlocked({ ...(item.meta || {}), detail_redirect: { kind: err.kind, url: item.source_url } }, item.source_url);
  delete meta.detail_skip;
  await markDone(supabase, item.id, { meta });
  const queueDepth = await getQueueDepth(supabase);
  return { action, externalId: item.external_id, queueDepth, notice };
}

// A page that was read: drop any earlier redirect or dateless mark, so the same URL failing again later
// is reported again, and keep this read's notice so the next read of the booking repeats it only if it
// changed (#344). Undefined (meta untouched) when nothing changes.
function readAgainMeta(item, noticeText = null) {
  const meta = { ...(item.meta || {}) };
  delete meta.detail_redirect;
  delete meta.detail_dateless;
  if (noticeText) meta.detail_notice = noticeText;
  else delete meta.detail_notice;
  if (JSON.stringify(meta) === JSON.stringify(item.meta || {})) return undefined;
  return { meta };
}

// A page without check-in/check-out isn't a booking page; the site's layout may have changed. Nothing
// was written (#344). No `detail_skip`, so a URL change still re-queues it. Kate hears once per URL.
async function finishDateless(supabase, item) {
  console.warn(`[SyncRunner:Detail] ⛔ ${item.external_id}: no dates on the page, nothing written`);
  const notice = item.meta?.detail_dateless === item.source_url ? null
    : `${item.external_id} "${item.title || ''}": its page had no check-in/check-out dates, so nothing was saved. The booking site's page layout may have changed.`;
  const meta = withRestoreBlocked({ ...(item.meta || {}), detail_dateless: item.source_url }, item.source_url);
  delete meta.detail_skip;
  await markDone(supabase, item.id, { meta });
  const queueDepth = await getQueueDepth(supabase);
  return { action: 'dateless_page', externalId: item.external_id, queueDepth, notice };
}

/**
 * Dequeue and process one item from the sync queue.
 *
 * Handles both appointment jobs and form jobs. Returns the action taken so
 * callers can loop until action === 'idle' to drain the queue.
 *
 * Does NOT call writeCronHealth — callers are responsible for health tracking.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 *   Must use the service role key.
 * @param {{ runResetStuck?: boolean }} [options]
 *   runResetStuck (default true): whether to reset stuck 'processing' items
 *   before dequeuing. Pass false when looping to avoid redundant DB queries
 *   on every iteration — the caller should call resetStuck once before the loop.
 * @returns {Promise<{
 *   action: 'idle'|'created'|'updated'|'unchanged'|'form_stored'|'skipped'|'failed'|'form_failed'|'save_failed'|'session_failed'|'session_cleared'|'site_blocked'|'redirected_to_schedule'|'redirected_elsewhere'|'dateless_page',
 *   notice?: string|null,  // a page that couldn't be read, for the caller's one alert per run (#344)
 *   externalId?: string,
 *   queueDepth?: number,
 *   error?: string,
 *   reason?: string,
 * }>}
 */
export async function runDetailSync(supabase, { runResetStuck = true } = {}) {
  // Get the session before dequeuing so we never need to put an item back on auth failure.
  let cookies;
  try {
    cookies = await getSiteSession(supabase);
  } catch (sessionErr) {
    if (sessionErr.code === 'SITE_BLOCKED') {
      console.log('[SyncRunner:Detail] ⛔ Booking site blocked: not dequeuing');
      return { action: 'site_blocked' };
    }
    console.error('[SyncRunner:Detail] ❌ Could not obtain session:', sessionErr.message);
    return { action: 'session_failed', error: sessionErr.message };
  }

  setSession(cookies, { supabase });

  // Reset stuck items — only needed on the first call in a loop, not every iteration.
  if (runResetStuck) {
    const resetCount = await resetStuckItems(supabase);
    if (resetCount > 0) {
      console.log(`[SyncRunner:Detail] ⚠️ Reset ${resetCount} stuck item(s) to pending`);
    }
  }

  const item = await dequeueOne(supabase);
  if (!item) {
    console.log('[SyncRunner:Detail] 📭 Queue empty — idle');
    return { action: 'idle' };
  }

  const itemType = item.type || 'appointment';
  const depth = await getQueueDepth(supabase);
  console.log(`[SyncRunner:Detail] 🐕 Processing 1 of ${depth + 1} queued: ${item.external_id} (type=${itemType}, retry=${item.retry_count ?? 0}/3)`);
  console.log(`[SyncRunner:Detail]    source_url: ${item.source_url}`);

  // ── Form fetch job ────────────────────────────────────────────────────────
  if (itemType === 'form') {
    const { boarding_id: boardingId, external_pet_id: externalPetId } = item.meta || {};

    if (!externalPetId) {
      console.log(`[SyncRunner:Detail] ⏭️ SKIP form ${item.external_id} — no external_pet_id (pre-v3 queue item)`);
      await markDone(supabase, item.id);
      const remaining = await getQueueDepth(supabase);
      return { action: 'skipped', reason: 'no_pet_id', externalId: item.external_id, queueDepth: remaining };
    }

    console.log(`[SyncRunner:Detail] 📋 Form job: boarding_id=${boardingId}, pet_id=${externalPetId}`);

    try {
      if (!(await formJobPetMatches(supabase, boardingId, externalPetId))) {
        console.log(`[SyncRunner:Detail] ⏭️ SKIP form ${item.external_id}: pet ${externalPetId} isn't its boarding's dog's pet ID`);
        await markDone(supabase, item.id, { meta: { ...item.meta, form_skip: 'pet_id_mismatch' } });
        const remaining = await getQueueDepth(supabase);
        return {
          action: 'skipped', reason: 'pet_id_mismatch', externalId: item.external_id, queueDepth: remaining,
          notice: `${item.external_id}: its form job is for pet ${externalPetId}, not its boarding's dog's pet ID, so no form was fetched`,
        };
      }
      await fetchAndStoreBoardingForm(supabase, boardingId, externalPetId, item.title || '');
      await markDone(supabase, item.id);
      const remaining = await getQueueDepth(supabase);
      console.log(`[SyncRunner:Detail] ✅ Form stored for boarding ${boardingId} — queue depth: ${remaining}`);
      return { action: 'form_stored', externalId: item.external_id, queueDepth: remaining };
    } catch (formErr) {
      if (formErr instanceof SiteThrottled) await requeueAndStop(supabase, item, formErr);
      if (formErr?.message && formErr.message.includes('Session expired')) {
        console.log('[SyncRunner:Detail] 🔒 SESSION_EXPIRED during form fetch — clearing session + re-queuing item');
        await clearSiteSession(supabase);
        await supabase
          .from('sync_queue')
          .update({ status: 'pending', processing_started_at: null })
          .eq('id', item.id);
        return { action: 'session_cleared', reason: 'session_expired' };
      }
      const msg = errorText(formErr);
      console.error(`[SyncRunner:Detail] ❌ Form fetch failed (retry ${(item.retry_count || 0) + 1}/3): ${msg}`);
      await markFailed(supabase, item.id, msg);
      const remaining = await getQueueDepth(supabase);
      return { action: 'form_failed', error: msg, externalId: item.external_id, queueDepth: remaining };
    }
  }

  // ── Appointment job (default) ─────────────────────────────────────────────
  const urlMatch = item.source_url.match(/\/schedule\/a\/([^/]+)\/(\d+)/);
  const [, appointmentId, timestamp] = urlMatch || [null, item.external_id, ''];

  let details;
  try {
    details = await fetchAppointmentDetails(appointmentId, timestamp);
  } catch (err) {
    if (err instanceof SiteThrottled) await requeueAndStop(supabase, item, err);
    if (err instanceof DetailRedirected) return finishRedirected(supabase, item, err);
    if (err?.message && err.message.includes('Session expired')) {
      console.log('[SyncRunner:Detail] 🔒 SESSION_EXPIRED during detail fetch — clearing session + re-queuing item');
      await clearSiteSession(supabase);
      await supabase
        .from('sync_queue')
        .update({ status: 'pending', processing_started_at: null })
        .eq('id', item.id);
      return { action: 'session_cleared', reason: 'session_expired' };
    }
    const msg = errorText(err);
    console.error(`[SyncRunner:Detail] ❌ Fetch failed (retry ${(item.retry_count || 0) + 1}/3): ${msg}`);
    await markFailed(supabase, item.id, msg);
    const remaining = await getQueueDepth(supabase);
    return { action: 'failed', error: msg, externalId: item.external_id, queueDepth: remaining };
  }

  // A page with no pet element is a staff member's dog, named only in the title (#49, #344)
  if (details.pets.length === 0) details.pet_name = nameFromTitle(item.title);

  // Post-detail filters — same logic as the browser sync path (sync.js).
  // Cron path is always boardingOnly; no date-range window (cursor handles scope).
  const { skip: shouldSkip, reason: skipReason } = applyDetailFilters(details, item.title);
  if (shouldSkip) {
    console.log(`[SyncRunner:Detail] ⏭️ SKIP ${item.external_id} — ${skipReason}`);
    // A booking already saved that's now declined or cancelled: its boardings learn it (#399). Not
    // fatal: the nightly sweep opens it again (it opens declined and cancelled ones still live).
    if (skipReason.startsWith('booking_status')) {
      try {
        await applyBookingStatus(supabase, item.external_id, details.booking_status, 'detail', details.booking_status_text ?? null);
      } catch (statusErr) {
        console.error(`[SyncRunner:Detail] ❌ ${item.external_id}: ${errorText(statusErr)}`);
      }
    }
    // Recorded so later URL changes on this item aren't taken as edits (#278, syncQueue.enqueue)
    await markDone(supabase, item.id, { meta: withRestoreBlocked({ ...(item.meta || {}), detail_skip: skipReason }, item.source_url) });
    const remaining = await getQueueDepth(supabase);
    return { action: 'skipped', reason: skipReason, externalId: item.external_id, queueDepth: remaining };
  }

  try {
    const saveResult = await mapAndSaveAppointment(details, { supabase, schedulePetIds: item.meta?.schedule_pet_ids ?? [] });
    if (saveResult.skipped === 'dateless_page') return finishDateless(supabase, item);
    // What couldn't be saved goes in the run's one alert, once per change of what it says (#344)
    const noticeText = saveResult.notices.length > 0
      ? `${item.external_id} "${item.title || ''}": ${saveResult.notices.join('; ')}`
      : null;
    // Stryker disable next-line ConditionalExpression: a null noticeText gives a null notice either way
    let notice = noticeText !== null && noticeText !== item.meta?.detail_notice ? noticeText : null;
    let readAgain = readAgainMeta(item, noticeText);
    // A cancelled booking back on the site, read and saved: un-cancel it, and say so (#316)
    if (item.meta?.restore) {
      const restore = await restoreArchivedBooking(supabase, item.external_id);
      const meta = { ...(readAgain?.meta ?? item.meta) };
      delete meta.restore;
      if (!restore.notArchived) {
        const restoreNotice = restore.restored
          ? `${item.external_id} "${item.title || ''}": back on the booking site, so its cancellation was cleared`
          : `${item.external_id} "${item.title || ''}": back on the booking site, but its dog(s) already have ${restore.conflicts.join(', ')} on those dates, so it stays cancelled`;
        notice = notice ? `${notice}; ${restoreNotice}` : restoreNotice;
        if (!restore.restored) meta.restore_blocked = item.source_url;
      }
      readAgain = { meta };
    }
    if (readAgain) await markDone(supabase, item.id, readAgain);
    else await markDone(supabase, item.id);

    const { stats } = saveResult;
    const action = stats.syncCreated ? 'created'
      : stats.syncUpdated || stats.dogUpdated || stats.boardingUpdated ? 'updated'
      : 'unchanged';

    const remaining = await getQueueDepth(supabase);
    console.log(`[SyncRunner:Detail] ✅ ${details.pet_name || details.external_id} → ${action} — queue depth: ${remaining}`);
    return { action, externalId: item.external_id, queueDepth: remaining, notice };
  } catch (saveErr) {
    const msg = errorText(saveErr);
    console.error(`[SyncRunner:Detail] ❌ Save failed (retry ${(item.retry_count || 0) + 1}/3): ${msg}`);
    await markFailed(supabase, item.id, msg);
    const remaining = await getQueueDepth(supabase);
    return { action: 'save_failed', error: msg, externalId: item.external_id, queueDepth: remaining };
  }
}
