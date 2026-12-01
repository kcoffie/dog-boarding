/**
 * The one writer of `boardings.booking_status`, and the nightly calendar codes (#399, ADR-013).
 *
 * Every path that learns a booking's status goes through applyBookingStatus: the nightly calendar
 * codes, reconcile and the past-request sweep (the page they open), and every detail read (the
 * detail cron, the Integration Check's drain and Sync Now, via mapping.js). Each real change is
 * written to every dog's boarding of the booking and logged in `booking_status_changes`.
 * A guard test fails if anything else updates `booking_status`.
 *
 * @requirements REQ-111
 */

import { statusFromCode, statusFromPageText, countsForPay } from '../../utils/bookingStatus.js';
import { siteDate, siteNow } from '../../utils/siteClock.js';
import { syncLogger } from './logger.js';

const log = syncLogger.log;
const warn = syncLogger.warn;

/** More bookings than this leaving pay in one night: none of those moves is applied (design note 3). */
export const MAX_LEAVING_PAY = 5;

/** Days after check-out that a request still Requested is named in the nightly alert. */
export const STARTED_REQUEST_DAYS = 35;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The status on a booking's page: its `.event-status` text, or none for a confirmed booking.
 * @param {string} html
 * @returns {{ status: string, text: string|null }}
 */
export function readEventStatus(html) {
  const match = html.match(/class="event-status">\s*<div[^>]*>\s*([^<]*?)\s*<\/div>/i);
  const text = match ? match[1].trim() : null;
  return { status: statusFromPageText(text), text };
}

// A page with no status block says only "not a request": it must not undo the stay's progress,
// or a page read during a stay would flip-flop with the calendar's code. The calendar's own code may.
// (`next` is never null here: both callers stop on a null status first.)
function shouldWrite(oldStatus, next, source) {
  const old = oldStatus ?? 'confirmed';
  if (old === next) return false;
  if (source !== 'calendar' && next === 'confirmed' && (old === 'in_progress' || old === 'completed')) return false;
  return true;
}

// The booking's boardings: its own ID for one pet, `<id>_pN` for the others
const bookingOf = (externalId) => (externalId ?? '').replace(/_p\d+$/, '');

async function writeChanges(supabase, bookingId, boardings, status, source, siteValue) {
  const changes = [];
  for (const b of boardings) {
    if (!shouldWrite(b.booking_status, status, source)) continue;
    const { error } = await supabase.from('boardings').update({ booking_status: status }).eq('id', b.id);
    if (error) throw new Error(`${b.external_id}'s status couldn't be saved: ${error.message}`);
    const change = {
      external_id: bookingId,
      boarding_id: b.id,
      old_status: b.booking_status ?? null,
      new_status: status,
      source,
      site_value: siteValue == null ? null : String(siteValue),
    };
    const { error: logErr } = await supabase.from('booking_status_changes').insert(change);
    if (logErr) throw new Error(`${b.external_id}'s status change couldn't be logged: ${logErr.message}`);
    log(`[BookingStatus] ${b.external_id}: ${change.old_status ?? '(none)'} → ${status} (${source}: ${change.site_value ?? 'no status block'})`);
    changes.push({ ...change, boarding_external_id: b.external_id, live: !b.cancelled_at });
  }
  return changes;
}

/**
 * Write a booking's status to every dog's boarding of it, logging each real change.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} bookingId - the bare booking ID (no `_pN`)
 * @param {string|null} status - one of BOOKING_STATUSES; null writes nothing
 * @param {'calendar'|'page'|'sweep'|'detail'} source
 * @param {string|number|null} siteValue - the calendar code or the page's text, as read
 * @returns {Promise<Array<Object>>} the changes made
 */
export async function applyBookingStatus(supabase, bookingId, status, source, siteValue) {
  if (status == null) return [];
  const { data, error } = await supabase
    .from('boardings')
    .select('id, external_id, booking_status, cancelled_at')
    .like('external_id', `${bookingId}%`);
  if (error) throw new Error(`${bookingId}'s boardings couldn't be read: ${error.message}`);
  const own = data.filter((b) => bookingOf(b.external_id) === bookingId);
  return writeChanges(supabase, bookingId, own, status, source, siteValue);
}

/**
 * The changes that move a live stay into or out of pay: the ones Kate hears about.
 * @param {Array<{old_status: string|null, new_status: string, live: boolean}>} changes
 */
export function payChanges(changes) {
  return changes.filter((c) => c.live && countsForPay(c.old_status) !== countsForPay(c.new_status));
}

/**
 * Apply the calendar's `data-status` codes from the nightly scan's daytime rows (one per booking
 * per day column). Blank or 0 says nothing. A booking shown with two different codes in one scan
 * is left alone and listed. If more than MAX_LEAVING_PAY bookings would leave pay, none of those
 * moves is applied (a parser or layout change, not a real night); every other move still is.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Array<{external_id: string, appointment_date: string, status: number}>} rows
 * @param {{ maxLeaving?: number }} [options]
 * @returns {Promise<{ changes: Object[], conflicts: string[], unknown: Array<{external_id: string, code: number}>,
 *   guard: {count: number}|null }>}
 */
export async function applyCalendarStatuses(supabase, rows, { maxLeaving = MAX_LEAVING_PAY } = {}) {
  const out = { changes: [], conflicts: [], unknown: [], guard: null };
  const codes = new Map();
  const days = [];
  for (const r of rows) {
    days.push(r.appointment_date);
    if (statusFromCode(r.status) == null) continue;
    if (!codes.has(r.external_id)) codes.set(r.external_id, new Set());
    codes.get(r.external_id).add(Number(r.status));
  }
  if (codes.size === 0) return out;
  days.sort();

  // The boardings on the days read (booking times are site clock values, ADR-009)
  const { data, error } = await supabase
    .from('boardings')
    .select('id, external_id, booking_status, cancelled_at')
    .lte('arrival_datetime', `${days[days.length - 1]}T23:59:59.999Z`)
    .gte('departure_datetime', `${days[0]}T00:00:00.000Z`);
  if (error) throw new Error(`the boardings on the scanned days couldn't be read: ${error.message}`);
  const byBooking = new Map();
  for (const b of data) {
    const id = bookingOf(b.external_id);
    if (!codes.has(id)) continue;
    if (!byBooking.has(id)) byBooking.set(id, []);
    byBooking.get(id).push(b);
  }

  const planned = [];
  for (const [id, boardings] of byBooking) {
    const seen = [...codes.get(id)];
    if (seen.length > 1) {
      warn(`[BookingStatus] ⚠️ ${id} shows codes ${seen.join(' and ')} in one scan: not changed`);
      out.conflicts.push(id);
      continue;
    }
    const status = statusFromCode(seen[0]);
    if (status === 'unknown') out.unknown.push({ external_id: id, code: seen[0] });
    const leaves = boardings.some((b) => !b.cancelled_at && shouldWrite(b.booking_status, status, 'calendar')
      && countsForPay(b.booking_status) && !countsForPay(status));
    planned.push({ id, boardings, status, code: seen[0], leaves });
  }

  const leaving = planned.filter((p) => p.leaves);
  if (leaving.length > maxLeaving) {
    out.guard = { count: leaving.length };
    warn(`[BookingStatus] ⚠️ ${leaving.length} bookings would leave pay tonight (more than ${maxLeaving}): none of those applied`);
  }
  for (const p of planned) {
    if (out.guard && p.leaves) continue;
    out.changes.push(...await writeChanges(supabase, p.id, p.boardings, p.status, 'calendar', p.code));
  }
  return out;
}

/**
 * Requests still Requested on or after their check-in day, until 35 days after check-out (the last
 * night is `final`). They're out of pay until the site moves them on, so Kate hears about each.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {Date} [now]
 * @returns {Promise<Array<{external_id: string, arrival: string, departure: string, final: boolean}>>}
 */
export async function startedRequests(supabase, now = new Date()) {
  const today = siteDate(siteNow(now));
  const oldest = new Date(Date.parse(today) - STARTED_REQUEST_DAYS * DAY_MS).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from('boardings')
    .select('external_id, arrival_datetime, departure_datetime')
    .eq('booking_status', 'pending')
    .is('cancelled_at', null)
    .lte('arrival_datetime', `${today}T23:59:59.999Z`)
    .gte('departure_datetime', `${oldest}T00:00:00.000Z`);
  if (error) throw new Error(`requests that have started couldn't be read: ${error.message}`);
  const seen = new Set();
  const out = [];
  for (const b of data) {
    const id = bookingOf(b.external_id);
    if (seen.has(id)) continue;
    seen.add(id);
    const departure = siteDate(b.departure_datetime);
    const daysAfter = (Date.parse(today) - Date.parse(departure)) / DAY_MS;
    out.push({ external_id: id, arrival: siteDate(b.arrival_datetime), departure, final: daysAfter >= STARTED_REQUEST_DAYS });
  }
  return out.sort((a, b) => (a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : 0));
}

export default { readEventStatus, applyBookingStatus, applyCalendarStatuses, startedRequests, payChanges };
