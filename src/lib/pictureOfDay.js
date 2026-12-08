/**
 * Picture of the Day — data layer for v4.1 Activity Intelligence.
 *
 * Queries daytime_appointments for today + yesterday, computes a per-worker
 * dog diff via series_id Sets, and returns structured JSON ready for image
 * rendering and WhatsApp delivery.
 *
 * Design: pure functions only — no side effects, no I/O. All DB access is
 * injected via the supabase client parameter. Fully unit-testable with
 * fixture data; no mocking of module internals required.
 *
 * @requirements REQ-v4.1
 */

import { createSyncLogger } from './scraper/logger.js';
import { WORKER_ORDER } from './workers.js';

const logger = createSyncLogger('PictureOfDay');
const log = logger.log;
const logWarn = logger.warn;

// WORKER_ORDER imported from src/lib/workers.js — single source of truth.

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

/**
 * Format a Date as YYYY-MM-DD using local time components.
 * Never uses toISOString (UTC trap).
 *
 * @param {Date} date
 * @returns {string}
 */
function toDateStr(date) {
  const y = date.getFullYear(); // real-moment: a calendar date, not a booking time
  const m = String(date.getMonth() + 1).padStart(2, '0'); // real-moment: a calendar date, not a booking time
  const d = String(date.getDate()).padStart(2, '0'); // real-moment: a calendar date, not a booking time
  return `${y}-${m}-${d}`;
}

/**
 * Parse a YYYY-MM-DD string into a local midnight Date.
 * Throws for invalid input — callers are responsible for pre-validating.
 *
 * @param {string} dateStr
 * @returns {Date}
 */
export function parseDateParam(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`Invalid date param: "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d); // local midnight, no UTC trap // real-moment: a calendar date, not a booking time
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid date param: "${dateStr}" does not resolve to a valid date.`);
  }
  return date;
}

/**
 * Return the YYYY-MM-DD string for the day before `date`.
 *
 * @param {Date} date
 * @returns {string}
 */
function yesterdayStr(date) {
  const d = new Date(date);
  d.setDate(d.getDate() - 1); // real-moment: a calendar date, not a booking time
  return toDateStr(d);
}

// ---------------------------------------------------------------------------
// DB query helpers
// ---------------------------------------------------------------------------

/**
 * Query DC/PG appointments for one date, grouped by worker_external_id.
 * Also computes max(updated_at) across all rows for the "as of" timestamp
 * displayed in the image header. This avoids a second DB round-trip.
 *
 * Error-handling: Supabase errors throw — caller decides fatal vs. retry.
 * An empty result is not an error (means no cron data yet for this date).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} dateStr - YYYY-MM-DD
 * @param {string} label   - 'today' | 'yesterday' (for log readability)
 * @returns {Promise<{ byWorker: Map<number, Array>, maxUpdatedAt: string|null }>}
 */
async function queryAppointmentsByDate(supabase, dateStr, label) {
  log(`Querying ${label} DC/PG appointments for ${dateStr}`);

  const { data, error } = await supabase
    .from('daytime_appointments')
    .select('external_id, series_id, worker_external_id, pet_names, client_name, service_category, title, updated_at')
    .eq('appointment_date', dateStr)
    .in('service_category', ['DC', 'PG'])
    .is('gone_at', null) // #387: a visit the schedule no longer shows is not on the roster
    .order('worker_external_id');

  if (error) {
    // Decision: DB error is fatal — we cannot render a meaningful image without data.
    logWarn(`Query failed for ${label} (${dateStr}): ${error.message} [code: ${error.code}]`);
    throw new Error(`DB query failed for ${label}: ${error.message}`);
  }

  // Compute max(updated_at) in JS — single pass, no extra query.
  // Decision: null when there are no rows (cron hasn't run yet for this date).
  // Numeric timestamp comparison (.getTime()) rather than string comparison —
  // ISO strings are lexicographically sortable but the intent should be explicit.
  let maxUpdatedAt = null;
  let maxUpdatedAtMs = 0;
  for (const row of data) {
    if (row.updated_at) {
      const ms = new Date(row.updated_at).getTime();
      if (ms > maxUpdatedAtMs) {
        maxUpdatedAtMs = ms;
        maxUpdatedAt = row.updated_at;
      }
    }
  }

  log(`${label} (${dateStr}): ${data.length} DC/PG rows, max updated_at: ${maxUpdatedAt ?? 'none'}`);

  // Decision: group by worker_external_id for O(1) diff lookup below.
  const byWorker = new Map();
  for (const row of data) {
    const wid = row.worker_external_id;
    if (!byWorker.has(wid)) byWorker.set(wid, []);
    byWorker.get(wid).push(row);
  }
  return { byWorker, maxUpdatedAt };
}

/**
 * Query boarding dogs present overnight on a given date.
 * Returns a deduplicated array of `{ name, arrival_datetime, departure_datetime }` objects.
 * The richer shape lets callers (intraday image, J-1 delta) show date ranges per dog.
 *
 * Uses the boardings table (source of truth for overnight stays) rather than
 * daytime_appointments service_category='Boarding', which only captures dogs
 * whose external appointment is typed as Boarding — missing dogs who have DC/PG
 * daytime appointments on the same day as their overnight stay.
 *
 * A dog is "overnight tonight" if:
 *   arrival_datetime  <  midnight(dateStr+1)  (arrived by end of today)
 *   departure_datetime >= midnight(dateStr+1)  (departs tomorrow or later)
 * Booking times are site clock values (ADR-009), so that midnight is 00:00Z in any zone.
 *
 * Error-handling: returns [] on DB error (boarders list is non-critical;
 * a failed boarders query should not block the image send).
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} dateStr - YYYY-MM-DD
 * @returns {Promise<Array<{name: string, arrival_datetime: string, departure_datetime: string}>>}
 */
export async function queryBoarders(supabase, dateStr) {
  log(`Querying boarders for ${dateStr} (from boardings table)`);

  // Site clock midnight of dateStr+1 — dogs staying overnight depart at or after it.
  // Date.UTC, not local time: right on any runtime, not only on Vercel's UTC (#353).
  const [y, m, d] = dateStr.split('-').map(Number);
  const nextDayMidnight = new Date(Date.UTC(y, m - 1, d + 1)); // handles month/day overflow
  const nextDayISO = nextDayMidnight.toISOString();

  log(`Boarders date boundary: arrival < ${nextDayISO} AND departure >= ${nextDayISO}`);

  const { data, error } = await supabase
    .from('boardings')
    .select('booking_status, cancelled_at, arrival_datetime, departure_datetime, dogs(name)')
    .lt('arrival_datetime', nextDayISO)
    .gte('departure_datetime', nextDayISO);

  if (error) {
    // Decision: non-fatal — return empty list and warn.
    logWarn(`Boarders query failed for ${dateStr}: ${error.message} — omitting from image`);
    return [];
  }

  // Deduplicate by name — a dog with multiple boarding rows (e.g. sync created
  // duplicates from the same AGYD booking) should appear only once.
  const seen = new Set();
  const boarders = [];
  for (const row of (data || [])) {
    // cancelled_at: reconciliation found it gone from the booking site (#322)
    // A declined or cancelled request is never a boarder, even before the nightly check cancels it (#399).
    // ('cancelled' was a spelling nothing writes; the sync writes 'canceled'.)
    if (row.cancelled_at || row.booking_status === 'canceled' || row.booking_status === 'declined') continue;
    const name = row.dogs?.name;
    if (name && !seen.has(name)) {
      seen.add(name);
      boarders.push({ name, arrival_datetime: row.arrival_datetime, departure_datetime: row.departure_datetime });
    }
  }

  log(`Boarders today: ${boarders.length} (${boarders.map(b => b.name).join(', ') || 'none'})`);
  return boarders;
}

/**
 * Query active workers from the workers table.
 * Returns Map<externalId, name>.
 *
 * Error-handling: returns empty Map on DB error; worker names fall back to
 * "Worker {id}" so the image still renders.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @returns {Promise<Map<number, string>>}
 */
async function queryWorkers(supabase) {
  const { data, error } = await supabase
    .from('workers')
    .select('external_id, name')
    .eq('active', true);

  if (error) {
    logWarn(`Workers query failed: ${error.message} — will use fallback names`);
    return new Map();
  }

  return new Map(data.map(w => [w.external_id, w.name]));
}

// ---------------------------------------------------------------------------
// Diff logic
// ---------------------------------------------------------------------------

/**
 * Compute the diff between today's and yesterday's appointments for one worker.
 *
 * Strategy: build Set<series_id> for each day. Events with a null series_id
 * cannot be tracked across days — they are treated as unchanged (conservative:
 * avoids false "new dog!" spam for series-less appointments).
 *
 * Returns a flat list with `isAdded` / `isRemoved` flags. The caller is
 * responsible for sorting (added → removed → unchanged) before rendering.
 *
 * @param {Array} todayAppts
 * @param {Array} yestAppts
 * @param {boolean} [skipDiff=false] - When true (Mondays), return all today's dogs
 *   as unchanged. IMPORTANT: do NOT implement this by passing empty yestAppts —
 *   an empty yestSeries causes every series-id dog to show as isAdded: true.
 * @returns {Array<{pet_names, client_name, series_id, title, isAdded, isRemoved}>}
 */
function computeWorkerDiff(todayAppts, yestAppts, skipDiff = false) {
  if (skipDiff) {
    // Monday path: return all today's dogs as unchanged, still deduplicated.
    // Dedup key is identical to the normal path so roster display is consistent.
    const dogs = todayAppts.map(a => ({
      pet_names: a.pet_names || [],
      client_name: a.client_name || '',
      series_id: a.series_id,
      title: a.title,
      isAdded: false,
      isRemoved: false,
    }));
    const seen = new Map();
    const deduped = [];
    for (const dog of dogs) {
      const key = dog.pet_names.slice().sort().join('|') || dog.title || dog.series_id || '';
      if (!seen.has(key)) {
        seen.set(key, deduped.length);
        deduped.push(dog);
      }
    }
    log(`Diff (skipDiff=Monday): ${todayAppts.length} today -> ${deduped.length} after dedup, all unchanged`);
    return deduped;
  }

  // Build series ID sets for set-difference comparison.
  const yestSeries = new Set(yestAppts.map(a => a.series_id).filter(Boolean));
  const todaySeries = new Set(todayAppts.map(a => a.series_id).filter(Boolean));

  // Today's dogs — flagged if their series didn't appear yesterday.
  const dogs = todayAppts.map(a => ({
    pet_names: a.pet_names || [],
    client_name: a.client_name || '',
    series_id: a.series_id,
    title: a.title,
    isAdded: Boolean(a.series_id) && !yestSeries.has(a.series_id),
    isRemoved: false,
  }));

  // Removed dogs — in yesterday but absent today.
  for (const yest of yestAppts) {
    if (yest.series_id && !todaySeries.has(yest.series_id)) {
      dogs.push({
        pet_names: yest.pet_names || [],
        client_name: yest.client_name || '',
        series_id: yest.series_id,
        title: yest.title,
        isAdded: false,
        isRemoved: true,
      });
    }
  }

  // Deduplicate by canonical pet_names key — a dog with multiple slots in one day
  // (e.g., morning DC + afternoon DC) should appear once in the roster.
  // When the same dog appears with different statuses, prefer added > removed > unchanged.
  const rankOf = d => (d.isAdded ? 0 : d.isRemoved ? 1 : 2);
  const seen = new Map(); // canonicalKey → index in deduped
  const deduped = [];
  for (const dog of dogs) {
    const key = dog.pet_names.slice().sort().join('|') || dog.title || dog.series_id || '';
    if (seen.has(key)) {
      const idx = seen.get(key);
      if (rankOf(dog) < rankOf(deduped[idx])) deduped[idx] = dog;
    } else {
      seen.set(key, deduped.length);
      deduped.push(dog);
    }
  }

  log(
    `Diff: ${todayAppts.length} today (${todaySeries.size} w/ series), ` +
    `${yestAppts.length} yesterday (${yestSeries.size} w/ series) -> ` +
    `${deduped.filter(d => d.isAdded).length} added, ` +
    `${deduped.filter(d => d.isRemoved).length} removed`
  );
  return deduped;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Fetch the full "picture of the day" data structure.
 *
 * Runs today, yesterday, workers, and boarders queries in parallel (Promise.all)
 * then computes per-worker diffs. Returns a data object suitable for both
 * image rendering (api/roster-image.js) and hash-based change detection.
 *
 * Error-handling: DB errors from the primary queries (today/yesterday) throw
 * so the caller (api/notify.js) can log and skip the send rather than sending
 * a broken image. The boarders and workers queries degrade gracefully.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Date} date - Local midnight date to generate the picture for
 * @returns {Promise<PictureOfDayData>}
 */
export async function getPictureOfDay(supabase, date) {
  const dateStr = toDateStr(date);
  const yestDateStr = yesterdayStr(date);

  log(`getPictureOfDay — date: ${dateStr}, yesterday: ${yestDateStr}`);

  // Run all four queries in parallel — none depend on each other.
  // todayResult carries { byWorker, maxUpdatedAt }; yesterday only needs byWorker.
  const [todayResult, yestResult, workerNames, boarders] = await Promise.all([
    queryAppointmentsByDate(supabase, dateStr, 'today'),
    queryAppointmentsByDate(supabase, yestDateStr, 'yesterday'),
    queryWorkers(supabase),
    queryBoarders(supabase, dateStr),
  ]);

  const todayByWorker = todayResult.byWorker;
  const yestByWorker = yestResult.byWorker;
  // lastSyncedAt: ISO timestamp of most recently updated today row, or null.
  // Decision: null means the midnight cron data is being used (no intra-day refresh ran).
  const lastSyncedAt = todayResult.maxUpdatedAt;

  // Decision log: zero today rows means cron hasn't run yet for this date.
  if (todayByWorker.size === 0) {
    logWarn(`No DC/PG data for ${dateStr} — cron may not have run yet for today`);
  }

  // Decision log: zero yesterday rows means diff has no baseline.
  if (yestByWorker.size === 0) {
    log(`No yesterday data for ${yestDateStr} — all today dogs will appear as added`);
  }

  // Monday gate: skip diff so dogs don't falsely show as added after the weekend.
  // Decision: date.getDay() === 1 in local time. The date param is always local midnight
  // (constructed via parseDateParam or new Date()), so getDay() is the correct local weekday.
  const isMonday = date.getDay() === 1; // real-moment: a calendar date, not a booking time
  if (isMonday) {
    log(`Monday detected (${dateStr}) — skipDiff=true, all dogs will render as unchanged`);
  }

  // Collect all worker IDs that appear in today or yesterday (excluding 0 = boardings).
  const allWorkerIds = new Set([...todayByWorker.keys(), ...yestByWorker.keys()]);
  allWorkerIds.delete(0);

  // Sort by known display order; unknown workers fall to the end sorted by ID.
  const sortedWorkerIds = [...allWorkerIds].sort((a, b) => {
    const ai = WORKER_ORDER.indexOf(a);
    const bi = WORKER_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a - b;
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });

  let hasUpdates = false;
  const workers = [];

  for (const workerId of sortedWorkerIds) {
    const todayAppts = todayByWorker.get(workerId) || [];
    const yestAppts = yestByWorker.get(workerId) || [];
    const name = workerNames.get(workerId) || `Worker ${workerId}`;

    const dogs = computeWorkerDiff(todayAppts, yestAppts, isMonday);

    // Sort within worker: added first → removed → unchanged.
    // Secondary: alphabetical by first pet name within each tier so the order
    // is deterministic regardless of DB query order (which can vary after a
    // refreshDaytimeSchedule upsert changes updated_at on existing rows).
    // A stable, deterministic sort here also stabilises hashPicture — identical
    // data must always produce the same hash regardless of which window ran.
    dogs.sort((a, b) => {
      const scoreA = a.isAdded ? 0 : a.isRemoved ? 1 : 2;
      const scoreB = b.isAdded ? 0 : b.isRemoved ? 1 : 2;
      if (scoreA !== scoreB) return scoreA - scoreB;
      const nameA = (a.pet_names[0] || a.series_id || '').toLowerCase();
      const nameB = (b.pet_names[0] || b.series_id || '').toLowerCase();
      return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
    });

    const addedCount = dogs.filter(d => d.isAdded).length;
    const removedCount = dogs.filter(d => d.isRemoved).length;
    if (addedCount > 0 || removedCount > 0) hasUpdates = true;

    log(`Worker ${name} (${workerId}): +${addedCount} added, -${removedCount} removed, ${todayAppts.length - addedCount} unchanged`);

    workers.push({ workerId, name, dogs, addedCount, removedCount });
  }

  // Monday: force hasUpdates false regardless of what computeWorkerDiff returned.
  // This prevents the UPDATED! badge from appearing on Mondays when there is no
  // meaningful prior-day baseline to compare against.
  if (isMonday && hasUpdates) {
    log(`hasUpdates forced false for Monday (was: true) — no weekend baseline`);
    hasUpdates = false;
  }

  log(`getPictureOfDay complete — ${workers.length} workers, ${boarders.length} boarders, hasUpdates: ${hasUpdates}, lastSyncedAt: ${lastSyncedAt ?? 'none'}`);

  // lastSyncedAt: ISO string or null. Rendered as "(as of HH:MM AM)" in the image header.
  // boarders: { name, arrival_datetime, departure_datetime }[] — rendered in Q Boarding box
  //   (R-1/PR #187) and included in hashPicture (J-1) so boarder changes trigger a resend.
  return { date: dateStr, workers, boarders, hasUpdates, lastSyncedAt };
}

// ---------------------------------------------------------------------------
// Change detection
// ---------------------------------------------------------------------------

/**
 * Compute a stable hash of the picture data for send-gate comparison.
 *
 * Uses djb2 over the JSON-serialized key fields. Not cryptographic — only
 * needs to be stable for identical inputs (same JS runtime, same data).
 * The hash captures which series IDs appear per worker and the boarder list.
 *
 * @param {object} data - Return value of getPictureOfDay
 * @returns {string} Unsigned 32-bit integer as a decimal string
 */
export function hashPicture(data) {
  // boarders included in hash as of J-1 (v6): boarders are rendered in the Q Boarding box
  // (R-1/PR #187) so boarder additions/removals must trigger a resend.
  // Sorted by name for stability — DB query order may vary.
  // lastSyncedAt intentionally excluded — timestamp changes must not trigger resend.
  const key = JSON.stringify({
    date: data.date,
    workers: data.workers.map(w => ({
      id: w.workerId,
      // Use series_id as the stable identifier; fall back to pet names for null-series rows.
      dogs: w.dogs.map(d => d.series_id || d.pet_names.join(',')),
    })),
    boarders: data.boarders.map(b => b.name).sort(),
  });

  // djb2 hash — fast, sufficient entropy for change detection.
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash) ^ key.charCodeAt(i);
    hash |= 0; // Force 32-bit
  }
  return String(hash >>> 0); // Unsigned
}

/**
 * Decide whether to send a notification given the time window and last hash.
 *
 * Gate logic:
 * - '4am'  → always send (first send of the day; establishes the baseline hash)
 * - '7am' | '8:30am' → send only if current hash differs from the last sent hash
 *
 * Error-handling: invalid window throws (caller should validate before calling).
 * null lastSentHash (no prior send today) → send with reason 'no_baseline'.
 *
 * @param {string} sendWindow  - '4am' | '7am' | '8:30am'
 * @param {object} data        - Current picture data
 * @param {string|null} lastSentHash
 * @returns {{ shouldSend: boolean, reason: string, currentHash: string }}
 */
export function shouldSendNotification(sendWindow, data, lastSentHash) {
  const VALID_WINDOWS = ['4am', '7am', '8:30am'];
  if (!VALID_WINDOWS.includes(sendWindow)) {
    throw new Error(`Invalid window: "${sendWindow}". Must be one of: ${VALID_WINDOWS.join(', ')}`);
  }

  const currentHash = hashPicture(data);

  if (sendWindow === '4am') {
    log(`shouldSend: window=4am — always send (hash: ${currentHash})`);
    return { shouldSend: true, reason: 'first_send_of_day', currentHash };
  }

  if (!lastSentHash) {
    log(`shouldSend: window=${sendWindow} — no baseline hash → send`);
    return { shouldSend: true, reason: 'no_baseline', currentHash };
  }

  if (currentHash === lastSentHash) {
    log(`shouldSend: window=${sendWindow} — hash unchanged (${currentHash}) → skip`);
    return { shouldSend: false, reason: 'no_change', currentHash };
  }

  log(`shouldSend: window=${sendWindow} — hash changed (${lastSentHash} → ${currentHash}) → send`);
  return { shouldSend: true, reason: 'data_changed', currentHash };
}
