/**
 * The one booking-status writer, the nightly calendar codes, and the "request has started" lines (#399).
 * Supabase is the in-memory fake (the database boundary only); booking IDs and names are synthetic.
 * Expected values worked out by hand from the design note (docs/specs/399-booking-status-design-note.md).
 * @requirements REQ-111
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createFakeSupabase } from './fakeSupabase.js';
import {
  readEventStatus,
  applyBookingStatus,
  applyCalendarStatuses,
  startedRequests,
  payChanges,
  MAX_LEAVING_PAY,
} from '../../lib/scraper/bookingStatus.js';

vi.mock('../../lib/scraper/logger.js', () => ({ syncLogger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

// The page shapes seen 2026-12-01: a status block for a request, a declined or a completed booking; none when confirmed
const page = (text) => `<div id="when-wrapper" data-start_scheduled="1795514400"></div>${text == null ? '' : `
    <div class="event-status"><div class="field-value">${text}</div></div>`}`;

let db;
const boarding = (external_id, booking_status, extra = {}) => db._addBoarding({
  external_id, booking_status, cancelled_at: null, dog_id: `dog-${external_id}`,
  arrival_datetime: '2026-11-24T10:00:00.000Z', departure_datetime: '2026-11-28T10:15:00.000Z', ...extra,
});
const statusOf = (external_id) => db._mockData.boardings.find((b) => b.external_id === external_id).booking_status;
const log = () => db._mockData.booking_status_changes;

beforeEach(() => { db = createFakeSupabase(); });

describe('readEventStatus: the booking page\'s status block', () => {
  it('a declined request\'s page reads declined, with the site\'s own words', () => {
    expect(readEventStatus(page('Declined'))).toEqual({ status: 'declined', text: 'Declined' });
  });
  it('a completed stay\'s page reads completed', () => expect(readEventStatus(page('Completed')).status).toBe('completed'));
  it('a page with no status block is a confirmed booking, with no text', () => {
    expect(readEventStatus(page(null))).toEqual({ status: 'confirmed', text: null });
  });
  it('"Request canceled" reads canceled', () => expect(readEventStatus(page('Request canceled')).status).toBe('canceled'));
});

describe('applyBookingStatus: the one writer', () => {
  it('writes every dog\'s boarding of the booking and logs one change row for each', async () => {
    const a = boarding('BKGAAA01', 'pending');
    const b = boarding('BKGAAA01_p1', 'pending');
    const changes = await applyBookingStatus(db, 'BKGAAA01', 'declined', 'page', 'Declined');
    expect(statusOf('BKGAAA01')).toBe('declined');
    expect(statusOf('BKGAAA01_p1')).toBe('declined');
    expect(changes).toHaveLength(2);
    expect(log()).toHaveLength(2);
    expect(log()[0]).toMatchObject({ external_id: 'BKGAAA01', boarding_id: a.id, old_status: 'pending', new_status: 'declined', source: 'page', site_value: 'Declined' });
    expect(log()[1].boarding_id).toBe(b.id);
  });

  it('leaves another booking whose ID only starts the same alone', async () => {
    boarding('BKGAAA01', 'pending');
    boarding('BKGAAA01X', 'pending');
    await applyBookingStatus(db, 'BKGAAA01', 'completed', 'detail', 'Completed');
    expect(statusOf('BKGAAA01X')).toBe('pending');
  });

  it('logs nothing when the status is what the app already holds', async () => {
    boarding('BKGAAA02', 'confirmed');
    const changes = await applyBookingStatus(db, 'BKGAAA02', 'confirmed', 'detail', null);
    expect(changes).toEqual([]);
    expect(log()).toEqual([]);
  });

  it('a page with no status block leaves a completed stay completed', async () => {
    boarding('BKGAAA03', 'completed');
    await applyBookingStatus(db, 'BKGAAA03', 'confirmed', 'detail', null);
    expect(statusOf('BKGAAA03')).toBe('completed');
    expect(log()).toEqual([]);
  });

  it('a page with no status block leaves a stay in progress in progress', async () => {
    boarding('BKGAAA04', 'in_progress');
    await applyBookingStatus(db, 'BKGAAA04', 'confirmed', 'page', null);
    expect(statusOf('BKGAAA04')).toBe('in_progress');
  });

  it('the calendar\'s Scheduled code does move a stay back from in progress (the calendar is the site\'s own word)', async () => {
    boarding('BKGAAA05', 'in_progress');
    await applyBookingStatus(db, 'BKGAAA05', 'confirmed', 'calendar', 1);
    expect(statusOf('BKGAAA05')).toBe('confirmed');
    expect(log()[0].site_value).toBe('1');
  });

  it('a page with no status block does confirm a request (the site accepted it)', async () => {
    boarding('BKGAAA06', 'pending');
    await applyBookingStatus(db, 'BKGAAA06', 'confirmed', 'detail', null);
    expect(statusOf('BKGAAA06')).toBe('confirmed');
    expect(log()[0].site_value).toBeNull();
  });

  it('no status (nothing read) writes nothing', async () => {
    boarding('BKGAAA07', 'pending');
    expect(await applyBookingStatus(db, 'BKGAAA07', null, 'calendar', 0)).toEqual([]);
    expect(statusOf('BKGAAA07')).toBe('pending');
  });

  it('an old row with no status is read as confirmed: a completed page moves it and logs "confirmed" as before', async () => {
    boarding('BKGAAA08', null);
    await applyBookingStatus(db, 'BKGAAA08', 'completed', 'detail', 'Completed');
    expect(log()[0]).toMatchObject({ old_status: null, new_status: 'completed' });
  });

  it('marks a cancelled boarding\'s change as not live', async () => {
    boarding('BKGAAA09', 'pending', { cancelled_at: '2026-11-25T16:15:00Z' });
    const [change] = await applyBookingStatus(db, 'BKGAAA09', 'declined', 'page', 'Declined');
    expect(change.live).toBe(false);
  });

  it('a failed write throws, so the run reports it', async () => {
    db = createFakeSupabase({ failOn: (table, op) => (table === 'boardings' && op === 'update' ? { message: 'boom' } : null) });
    boarding('BKGAAA10', 'pending');
    await expect(applyBookingStatus(db, 'BKGAAA10', 'declined', 'page', 'Declined')).rejects.toThrow('boom');
  });
});

describe('payChanges: the changes that move a live stay into or out of pay', () => {
  it('keeps pending → completed and confirmed → declined; drops completed → in progress and a cancelled boarding\'s', () => {
    const c = (old_status, new_status, live = true) => ({ old_status, new_status, live });
    const kept = payChanges([c('pending', 'completed'), c('confirmed', 'declined'), c('completed', 'in_progress'), c('pending', 'completed', false)]);
    expect(kept).toEqual([c('pending', 'completed'), c('confirmed', 'declined')]);
  });
});

// Daytime parser rows: one per booking per day column (appointment_date), status = data-status
const row = (external_id, appointment_date, status) => ({ external_id, appointment_date, status });

describe('applyCalendarStatuses: the nightly scan\'s calendar codes', () => {
  it('a request the calendar shows completed (6) becomes completed, logged as calendar with the code', async () => {
    boarding('BKGCAL01', 'pending');
    const out = await applyCalendarStatuses(db, [row('BKGCAL01', '2026-11-27', 6), row('BKGCAL01', '2026-11-28', 6)]);
    expect(statusOf('BKGCAL01')).toBe('completed');
    expect(log()[0]).toMatchObject({ source: 'calendar', site_value: '6', old_status: 'pending', new_status: 'completed' });
    expect(out.changes).toHaveLength(1);
  });

  it('a blank or 0 code writes nothing', async () => {
    boarding('BKGCAL02', 'pending');
    await applyCalendarStatuses(db, [row('BKGCAL02', '2026-11-27', 0)]);
    expect(statusOf('BKGCAL02')).toBe('pending');
    expect(log()).toEqual([]);
  });

  it('a blank day column beside a coded one uses the coded one', async () => {
    boarding('BKGCAL03', 'pending');
    await applyCalendarStatuses(db, [row('BKGCAL03', '2026-11-27', 0), row('BKGCAL03', '2026-11-28', 5)]);
    expect(statusOf('BKGCAL03')).toBe('in_progress');
  });

  it('two different codes for one booking in one scan: nothing written, the booking listed', async () => {
    boarding('BKGCAL04', 'pending');
    const out = await applyCalendarStatuses(db, [row('BKGCAL04', '2026-11-27', 2), row('BKGCAL04', '2026-11-28', 6)]);
    expect(statusOf('BKGCAL04')).toBe('pending');
    expect(out.conflicts).toEqual(['BKGCAL04']);
  });

  it('a code nobody has seen is written as unknown and listed with its code', async () => {
    boarding('BKGCAL05', 'confirmed');
    const out = await applyCalendarStatuses(db, [row('BKGCAL05', '2026-11-27', 9)]);
    expect(statusOf('BKGCAL05')).toBe('unknown');
    expect(out.unknown).toEqual([{ external_id: 'BKGCAL05', code: 9 }]);
  });

  it('a daycare listing with no boarding writes nothing', async () => {
    const out = await applyCalendarStatuses(db, [row('BKGDAY01', '2026-11-27', 6)]);
    expect(out.changes).toEqual([]);
    expect(log()).toEqual([]);
  });

  it('a boarding outside the scanned days is not touched', async () => {
    boarding('BKGCAL06', 'pending', { arrival_datetime: '2026-12-20T10:00:00.000Z', departure_datetime: '2026-12-22T10:00:00.000Z' });
    await applyCalendarStatuses(db, [row('BKGCAL06', '2026-11-27', 6)]);
    expect(statusOf('BKGCAL06')).toBe('pending');
  });

  it('both dogs of a two-dog booking move together', async () => {
    boarding('BKGCAL07', 'pending');
    boarding('BKGCAL07_p1', 'pending');
    await applyCalendarStatuses(db, [row('BKGCAL07', '2026-11-27', 1)]);
    expect(statusOf('BKGCAL07')).toBe('confirmed');
    expect(statusOf('BKGCAL07_p1')).toBe('confirmed');
  });

  describe('mass-change guard', () => {
    const leaving = (n) => Array.from({ length: n }, (_, i) => `BKGOUT0${i}`);
    it(`more than ${MAX_LEAVING_PAY} bookings leaving pay in one night: none of those applied, the rest still are`, async () => {
      for (const id of leaving(MAX_LEAVING_PAY + 1)) boarding(id, 'confirmed');
      boarding('BKGINTO1', 'pending');
      const out = await applyCalendarStatuses(db, [
        ...leaving(MAX_LEAVING_PAY + 1).map((id) => row(id, '2026-11-27', 2)),
        row('BKGINTO1', '2026-11-27', 6),
      ]);
      for (const id of leaving(MAX_LEAVING_PAY + 1)) expect(statusOf(id)).toBe('confirmed');
      expect(statusOf('BKGINTO1')).toBe('completed');
      expect(out.guard).toEqual({ count: MAX_LEAVING_PAY + 1 });
    });

    it(`exactly ${MAX_LEAVING_PAY} leaving pay are applied`, async () => {
      for (const id of leaving(MAX_LEAVING_PAY)) boarding(id, 'confirmed');
      const out = await applyCalendarStatuses(db, leaving(MAX_LEAVING_PAY).map((id) => row(id, '2026-11-27', 2)));
      for (const id of leaving(MAX_LEAVING_PAY)) expect(statusOf(id)).toBe('pending');
      expect(out.guard).toBeNull();
    });

    it('moves among countable statuses never trip it', async () => {
      for (const id of leaving(MAX_LEAVING_PAY + 2)) boarding(id, 'confirmed');
      const out = await applyCalendarStatuses(db, leaving(MAX_LEAVING_PAY + 2).map((id) => row(id, '2026-11-27', 6)));
      expect(out.guard).toBeNull();
      expect(statusOf('BKGOUT00')).toBe('completed');
    });

    it('a cancelled boarding leaving pay doesn\'t count toward it', async () => {
      for (const id of leaving(MAX_LEAVING_PAY + 1)) boarding(id, 'confirmed', { cancelled_at: '2026-11-25T16:15:00Z' });
      const out = await applyCalendarStatuses(db, leaving(MAX_LEAVING_PAY + 1).map((id) => row(id, '2026-11-27', 2)));
      expect(out.guard).toBeNull();
    });
  });
});

describe('startedRequests: a request still Requested on or after check-in', () => {
  // San Francisco 2026-12-01 at noon is 20:00 UTC
  const NOW = new Date('2026-12-01T20:00:00Z');
  const stay = (id, arrival, departure, status = 'pending', extra = {}) => boarding(id, status, {
    arrival_datetime: `${arrival}T10:00:00.000Z`, departure_datetime: `${departure}T10:00:00.000Z`, ...extra,
  });

  it('a request that arrived yesterday is listed, not final', async () => {
    stay('BKGREQ01', '2026-11-30', '2026-12-03');
    expect(await startedRequests(db, NOW)).toEqual([{ external_id: 'BKGREQ01', arrival: '2026-11-30', departure: '2026-12-03', final: false }]);
  });

  it('a request arriving today counts as started', async () => {
    stay('BKGREQ02', '2026-12-01', '2026-12-03');
    expect((await startedRequests(db, NOW)).map((r) => r.external_id)).toEqual(['BKGREQ02']);
  });

  it('a request arriving tomorrow is not listed', async () => {
    stay('BKGREQ03', '2026-12-02', '2026-12-03');
    expect(await startedRequests(db, NOW)).toEqual([]);
  });

  it('34 days after check-out: still listed, not final', async () => {
    stay('BKGREQ04', '2026-10-20', '2026-10-28');
    expect((await startedRequests(db, NOW))[0].final).toBe(false);
  });

  it('35 days after check-out: listed one last time, final', async () => {
    stay('BKGREQ05', '2026-10-20', '2026-10-27');
    expect((await startedRequests(db, NOW))[0]).toMatchObject({ external_id: 'BKGREQ05', final: true });
  });

  it('36 days after check-out: no longer listed', async () => {
    stay('BKGREQ06', '2026-10-20', '2026-10-26');
    expect(await startedRequests(db, NOW)).toEqual([]);
  });

  it('a cancelled request and a completed stay are not listed', async () => {
    stay('BKGREQ07', '2026-11-30', '2026-12-03', 'pending', { cancelled_at: '2026-11-30T08:00:00Z' });
    stay('BKGREQ08', '2026-11-30', '2026-12-03', 'completed');
    expect(await startedRequests(db, NOW)).toEqual([]);
  });

  it('a two-dog request is listed once, by its booking ID', async () => {
    stay('BKGREQ09', '2026-11-30', '2026-12-03');
    stay('BKGREQ09_p1', '2026-11-30', '2026-12-03');
    expect((await startedRequests(db, NOW)).map((r) => r.external_id)).toEqual(['BKGREQ09']);
  });
});

// Stryker survivors on the first build: each of these names a rule the tests above didn't pin
describe('REQ-111: edges of the writer and the calendar codes', () => {
  const failing = (table, op) => createFakeSupabase({ failOn: (t, o) => (t === table && o === op ? { message: 'db down' } : null) });

  it('a booking\'s tenth dog (_p10) is written with the rest', async () => {
    boarding('BKGEDG01', 'pending');
    boarding('BKGEDG01_p10', 'pending');
    await applyBookingStatus(db, 'BKGEDG01', 'completed', 'detail', 'Completed');
    expect(statusOf('BKGEDG01_p10')).toBe('completed');
  });

  it('an old row with no status is read as confirmed: the calendar\'s Scheduled code logs nothing', async () => {
    boarding('BKGEDG02', null);
    await applyCalendarStatuses(db, [row('BKGEDG02', '2026-11-27', 1)]);
    expect(log()).toEqual([]);
  });

  it('the boardings can\'t be read: the writer throws, naming the booking', async () => {
    db = failing('boardings', 'select');
    await expect(applyBookingStatus(db, 'BKGEDG03', 'declined', 'page', 'Declined')).rejects.toThrow("BKGEDG03's boardings couldn't be read: db down");
  });

  it('the change can\'t be logged: the writer throws', async () => {
    db = failing('booking_status_changes', 'insert');
    boarding('BKGEDG04', 'pending');
    await expect(applyBookingStatus(db, 'BKGEDG04', 'declined', 'page', 'Declined')).rejects.toThrow("BKGEDG04's status change couldn't be logged: db down");
  });

  it('the calendar\'s boardings can\'t be read: it throws', async () => {
    db = failing('boardings', 'select');
    await expect(applyCalendarStatuses(db, [row('BKGEDG05', '2026-11-27', 6)])).rejects.toThrow("the boardings on the scanned days couldn't be read: db down");
  });

  it('rows given latest day first still cover the earliest day scanned', async () => {
    boarding('BKGEDG06', 'pending', { arrival_datetime: '2026-11-20T10:00:00.000Z', departure_datetime: '2026-11-21T10:00:00.000Z' });
    await applyCalendarStatuses(db, [row('BKGXXX99', '2026-11-28', 1), row('BKGEDG06', '2026-11-21', 6)]);
    expect(statusOf('BKGEDG06')).toBe('completed');
  });

  it('a boarding on the scanned days with no calendar row of its own is left alone', async () => {
    boarding('BKGEDG07', 'pending');
    const out = await applyCalendarStatuses(db, [row('BKGOTHER', '2026-11-27', 6)]);
    expect(statusOf('BKGEDG07')).toBe('pending');
    expect(out).toEqual({ changes: [], conflicts: [], unknown: [], guard: null });
  });

  it('a known code is not listed as unknown', async () => {
    boarding('BKGEDG08', 'pending');
    expect((await applyCalendarStatuses(db, [row('BKGEDG08', '2026-11-27', 6)])).unknown).toEqual([]);
  });

  it('a two-dog booking with one dog cancelled still counts toward the guard through its live dog', async () => {
    for (let i = 0; i < MAX_LEAVING_PAY + 1; i++) {
      boarding(`BKGTWO0${i}`, 'confirmed', { cancelled_at: '2026-11-25T16:15:00Z' });
      boarding(`BKGTWO0${i}_p1`, 'confirmed');
    }
    const out = await applyCalendarStatuses(db, Array.from({ length: MAX_LEAVING_PAY + 1 }, (_, i) => row(`BKGTWO0${i}`, '2026-11-27', 2)));
    expect(out.guard).toEqual({ count: MAX_LEAVING_PAY + 1 });
  });

  it('started requests are listed by arrival, earliest first', async () => {
    const NOW = new Date('2026-12-01T20:00:00Z');
    boarding('BKGLATE1', 'pending', { arrival_datetime: '2026-11-30T10:00:00.000Z', departure_datetime: '2026-12-03T10:00:00.000Z' });
    boarding('BKGEARL1', 'pending', { arrival_datetime: '2026-11-28T10:00:00.000Z', departure_datetime: '2026-12-03T10:00:00.000Z' });
    boarding('BKGMIDL1', 'pending', { arrival_datetime: '2026-11-29T10:00:00.000Z', departure_datetime: '2026-12-03T10:00:00.000Z' });
    expect((await startedRequests(db, NOW)).map((r) => r.external_id)).toEqual(['BKGEARL1', 'BKGMIDL1', 'BKGLATE1']);
  });

  it('started requests can\'t be read: it throws', async () => {
    db = failing('boardings', 'select');
    await expect(startedRequests(db, new Date('2026-12-01T20:00:00Z'))).rejects.toThrow("requests that have started couldn't be read: db down");
  });
});
