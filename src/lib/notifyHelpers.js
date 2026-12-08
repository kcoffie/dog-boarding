/* global process */
/**
 * Notify helper functions extracted for testability.
 *
 * `refreshDaytimeSchedule` was previously inlined in api/notify.js. It is
 * extracted here so it can be unit-tested without standing up the HTTP handler.
 *
 * @requirements REQ-v5.0-M1-2, REQ-657
 */

import { getSiteSession, clearSiteSession } from './scraper/siteAccess.js';
import { setSession, authenticatedFetch, SiteThrottled } from './scraper/auth.js';
import { parseDaytimeSchedulePageDetailed, judgedDates, wasRedirected, saveDaytimePage } from './scraper/daytimeSchedule.js';

const BASE_URL = process.env.VITE_EXTERNAL_SITE_URL || 'https://agirlandyourdog.com';

/**
 * Refresh today's daytime schedule data from the external site before building
 * the image. This ensures the 7am and 8:30am sends reflect actual changes made
 * after the midnight cron ran, making the hash-change gate meaningful.
 *
 * Strategy: mirrors the fetch + parse + upsert pattern from cron-schedule.js
 * scoped to just the current day with no side effects on boarding sync state.
 *
 * Error-handling: ALL errors are caught internally — this is a best-effort
 * pre-flight. A missing session, failed fetch, or upsert error logs a warning
 * and returns { refreshed: false } so the caller continues with stale DB data.
 * The send must never be blocked by a refresh failure.
 *
 * Exit paths:
 *   0. breaker tripped (#324)           → { refreshed: false, warning: null } (it alerted when it tripped)
 *   1. getSiteSession throws            → { refreshed: false, warning: 'Session unavailable: ...' }
 *   2. authenticatedFetch throws SESSION_EXPIRED → clears session → { refreshed: false, warning: '...' }
 *   3. authenticatedFetch throws (other) → { refreshed: false, warning: 'Schedule fetch failed: ...' }
 *   4. rows.length === 0 + large HTML   → { refreshed: true, rowCount: 0, warning: '...access-denied...' }
 *   5. rows.length === 0 + small HTML   → { refreshed: true, rowCount: 0, warning: '...small/empty...' }
 *   6. Saved                            → { refreshed: true, rowCount: N, warning: null }, or a warning for a held
 *      day or a page that judged no day (#387)
 *   6a. Save failed                     → { refreshed: false, rowCount: 0, warning: '...saving it failed...' }
 *   7. Unexpected error (outer catch)   → { refreshed: false, warning: 'Unexpected refresh error: ...' }
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Date} date - Local Date for the day being notified (usually today)
 * @returns {Promise<{ refreshed: boolean, rowCount: number, warning: string|null }>}  warning: a failed fetch, parse
 *   or save, a held day, or a page that judged no day (#387)
 */
export async function refreshDaytimeSchedule(supabase, date) {
  // Outer try/catch ensures this function NEVER throws — every exit path returns
  // { refreshed: boolean, rowCount: number, warning: string|null }.
  try {
    // The stored session; never logs in (#324).
    let cookies;
    try {
      cookies = await getSiteSession(supabase);
    } catch (sessionErr) {
      if (sessionErr.code === 'SITE_BLOCKED') {
        console.warn('[Notify/Refresh] Booking site blocked — skipping live refresh, using DB data');
        return { refreshed: false, rowCount: 0, warning: null };
      }
      console.warn(`[Notify/Refresh] Could not obtain session: ${sessionErr.message} — skipping live refresh, using stale DB data`);
      return { refreshed: false, rowCount: 0, warning: `Session unavailable: ${sessionErr.message}` };
    }

    // Inject session cookies so authenticatedFetch uses them.
    setSession(cookies, { supabase });

    // Build the week-page URL for today. Month and day are NOT zero-padded —
    // the external site uses bare numbers in its URL (e.g. /schedule/days-7/2026/3/6).
    const y = date.getFullYear();
    const m = date.getMonth() + 1; // 0-indexed → 1-indexed
    const d = date.getDate();
    const url = `${BASE_URL}/schedule/days-7/${y}/${m}/${d}`;
    console.log(`[Notify/Refresh] Fetching schedule for ${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')} from ${url}`);

    let html;
    let redirected;
    const fetchedAt = new Date().toISOString();
    try {
      const response = await authenticatedFetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      html = await response.text();
      redirected = wasRedirected(response, url, date);
    } catch (err) {
      // SESSION_EXPIRED: clear the cached session so cron-auth re-authenticates.
      if (err.message === 'SESSION_EXPIRED') {
        console.warn('[Notify/Refresh] Session expired — clearing cached session so cron-auth re-authenticates');
        await clearSiteSession(supabase).catch(e =>
          console.warn(`[Notify/Refresh] clearSiteSession also failed: ${e.message}`)
        );
        return { refreshed: false, rowCount: 0, warning: 'Session expired — cron-auth will re-authenticate at midnight' };
      }
      // A 429/403 tripped the breaker, which alerted: don't send a second alert for it (#324)
      if (err instanceof SiteThrottled) {
        console.warn(`[Notify/Refresh] ${err.message} — continuing with DB data`);
        return { refreshed: false, rowCount: 0, warning: null };
      }
      console.warn(`[Notify/Refresh] Fetch failed (${err.message}) — continuing with stale DB data`);
      return { refreshed: false, rowCount: 0, warning: `Schedule fetch failed: ${err.message}` };
    }

    console.log(`[Notify/Refresh] Fetched HTML — ${html.length} bytes`);

    const { rows, skipped } = parseDaytimeSchedulePageDetailed(html);
    const judged = judgedDates({ rows, skipped, redirected, pageDate: date });
    console.log(`[Notify/Refresh] Parsed ${rows.length} daytime events; judges ${judged.join(', ') || 'no date'}`);

    let parseWarning = null;
    if (rows.length === 0) {
      const sizeNote = html.length > 10000 ? 'possible access-denied redirect' : 'small/empty response';
      console.warn(`[Notify/Refresh] 0 events parsed from ${html.length}-byte response — ${sizeNote}`);
      if (html.length > 10000) {
        console.warn(`[Notify/Refresh] HTML preview: ${html.slice(0, 150).replace(/\s+/g, ' ')}`);
      }
      parseWarning = `Schedule fetched (${html.length} bytes) but 0 daytime events parsed — ${sizeNote}`;
    }

    // #387: save the page and mark the judged days' visits it no longer shows
    const { upserted, marked, held, errors } = await saveDaytimePage(supabase, { rows, judged, fetchedAt });
    console.log(`[Notify/Refresh] Saved ${upserted} rows, marked ${marked} gone${held.length ? `, held ${held.join(', ')}` : ''}${errors ? ', save failed' : ''}`);

    // A failed save or a held day alerts (through the caller's refresh alert): never silent
    const saveFailed = errors > 0 ? 'Schedule fetched but saving it failed: the roster uses the last saved data' : null;
    const heldWarning = held.length > 0
      ? `Schedule fetched, but ${held.join(', ')} would lose 2 or more visits, more than half of them: not marked (check the schedule page)`
      : null;
    const notJudged = redirected || skipped > 0
      ? `Schedule fetched but no day judged (${redirected ? 'the page was redirected' : `${skipped} visit(s) unreadable`}): removed visits stay on the roster until the next good read`
      : null;

    return { refreshed: errors === 0, rowCount: upserted, warning: saveFailed ?? parseWarning ?? heldWarning ?? notJudged }; // one alert a day: a failed save first

  } catch (err) {
    console.warn(`[Notify/Refresh] Unexpected error: ${err.message} — continuing with stale DB data`);
    return { refreshed: false, rowCount: 0, warning: `Unexpected refresh error: ${err.message}` };
  }
}
