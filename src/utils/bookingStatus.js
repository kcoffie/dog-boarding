/**
 * A booking's status on the booking site, and which statuses count in pay (#399, ADR-013).
 *
 * The site gives a status two ways: the calendar link's numeric `data-status` and the booking page's
 * `.event-status` text (none for a normal confirmed booking). Both map to one of seven statuses.
 * Only confirmed, in-progress and completed stays count in nights and money (Kate, 2026-12-01).
 * Pure: shared by the sync (src/lib/scraper/bookingStatus.js) and every screen.
 *
 * @requirements REQ-111
 */

export const BOOKING_STATUSES = Object.freeze(['confirmed', 'in_progress', 'completed', 'pending', 'declined', 'canceled', 'unknown']);

const COUNTED = new Set(['confirmed', 'in_progress', 'completed']);

// Calendar codes read on 2026-12-01: 1 Scheduled, 2 Requested, 5 In progress, 6 Completed
const BY_CODE = { 1: 'confirmed', 2: 'pending', 5: 'in_progress', 6: 'completed' };

/**
 * The status a calendar `data-status` code stands for. Blank, 0 or not a number says nothing
 * (null: never written); any other number is `unknown`.
 * @param {number|string|null|undefined} code
 * @returns {string|null}
 */
export function statusFromCode(code) {
  const n = Number(code);
  // Number(null) and Number('') are 0, Number(undefined) is NaN: all say nothing
  if (!Number.isInteger(n) || n === 0) return null;
  return BY_CODE[n] ?? 'unknown';
}

/**
 * The status a booking page's `.event-status` text stands for, first match wins. No status block
 * (null) is a normal confirmed booking; text nobody has seen is `unknown`.
 * @param {string|null|undefined} text
 * @returns {string}
 */
export function statusFromPageText(text) {
  if (text == null) return 'confirmed';
  if (/cancel/i.test(text)) return 'canceled';
  if (/declin/i.test(text)) return 'declined';
  if (/complet/i.test(text)) return 'completed';
  if (/progress/i.test(text)) return 'in_progress';
  if (/request/i.test(text)) return 'pending';
  return 'unknown';
}

/**
 * Whether a stay with this status counts in nights and pay. An old row with no status reads as
 * confirmed, as useBoardings does.
 * @param {string|null|undefined} status
 * @returns {boolean}
 */
export function countsForPay(status) {
  return status == null || COUNTED.has(status);
}

/**
 * The boardings that count in nights and money: live (not cancelled) and with a status that counts.
 * Every view that counts nights or money reads boardings through this (guard test).
 * @param {Array<{cancelledAt?: string|null, bookingStatus?: string|null}>} boardings
 * @returns {Array}
 */
export function countedBoardings(boardings) {
  return boardings.filter((b) => !b.cancelledAt && countsForPay(b.bookingStatus));
}
