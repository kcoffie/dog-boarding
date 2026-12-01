/**
 * #399: the removed-bookings check reads the status on the page it already opens, and a small sweep
 * opens past requests that left the calendar. A declined or cancelled request is cancelled in the app
 * (every dog) and its sync row archived; any other status is written and logged. Expected values by hand;
 * booking IDs and names are synthetic; booking times are site clock values (ADR-009).
 * @requirements REQ-111, REQ-108
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../lib/scraper/auth.js', async (importOriginal) => ({
  ...(await importOriginal()),
  authenticatedFetch: vi.fn(),
}));
vi.mock('../../lib/alertKate.js', () => ({ alertAndLog: vi.fn(async () => true) }));

import { reconcileScheduleWindow, alertReconcile, statusReport, applyCalendarCodes } from '../../lib/scraper/syncRunner.js';
import { sweepPastRequests, SWEEP_MAX, SWEEP_RECHECK_DAYS } from '../../lib/scraper/reconcile.js';
import { authenticatedFetch, SiteThrottled } from '../../lib/scraper/auth.js';
import { alertAndLog } from '../../lib/alertKate.js';
import { createFakeSupabase } from './fakeSupabase.js';

const SITE = 'https://agirlandyourdog.com';
const url = (id) => `${SITE}/schedule/a/${id}/1795514400`;
const newUrl = (id) => `${SITE}/schedule/a/${id}/1795600800`;
const gone = () => ({ status: 302, headers: { get: (h) => (h.toLowerCase() === 'location' ? `${SITE}/schedule` : null) }, text: async () => '' });
const login = () => ({ status: 302, headers: { get: (h) => (h.toLowerCase() === 'location' ? `${SITE}/login` : null) }, text: async () => '' });
// The page shapes seen 2026-12-01: a status block, or none for a confirmed booking
const pageWith = (text) => () => ({
  status: 200, headers: { get: () => null },
  text: async () => `<div id="when-wrapper" data-start_scheduled="1795514400"></div>${text == null ? '' : `<div class="event-status"><div class="field-value">${text}</div></div>`}`,
});
const answers = (byUrl) => authenticatedFetch.mockImplementation(async (u) => {
  const id = Object.keys(byUrl).find((k) => u === url(k) || u === newUrl(k));
  if (!id) throw new Error(`unexpected page load ${u}`);
  return byUrl[id]();
});
const opened = () => authenticatedFetch.mock.calls.map(([u]) => u.split('/')[5]);

function booking(db, id, checkIn, checkOut, { status = 'pending', dogs = 1, checked = null } = {}) {
  db._addSyncAppointment({
    external_id: id, source_url: url(id), service_type: `${id} title`, pet_name: 'Dog A',
    check_in_datetime: checkIn, check_out_datetime: checkOut, sync_status: 'active', status_checked_at: checked,
  });
  for (let i = 0; i < dogs; i++) {
    db._addBoarding({
      external_id: i === 0 ? id : `${id}_p${i}`, dog_id: `dog-${id}-${i}`, cancelled_at: null, cancellation_reason: null,
      booking_status: status, arrival_datetime: checkIn, departure_datetime: checkOut,
    });
  }
}
const boardingOf = (db, externalId) => db._mockData.boardings.find((b) => b.external_id === externalId);
const syncRow = (db, id) => db._mockData.sync_appointments.find((r) => r.external_id === id);
const changes = (db) => db._mockData.booking_status_changes;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

// ─── Reconcile: the page it opens ────────────────────────────────────────────

// Pages Tue 10-27 and Tue 11-03: the window is Mon 10-26 to before Sun 11-08 (see removedBookings.test.js)
const PAGES = [new Date(2026, 9, 27), new Date(2026, 10, 3)];
const NIGHT = new Date('2026-10-30T00:05:00Z');
const night = (db) => reconcileScheduleWindow(db, { seenIds: new Set(), appointments: [], pageDates: PAGES, pageCounts: [12, 9], now: NIGHT });
const IN_WINDOW = ['2026-11-03T16:00:00+00:00', '2026-11-06T17:00:00+00:00'];

describe('REQ-111: reconcile reads the status on the page it opens', () => {
  it('a declined request: every dog cancelled as declined_on_site, the sync row archived, the change logged', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKDECL01', ...IN_WINDOW, { dogs: 2 });
    answers({ BKDECL01: pageWith('Declined') });
    const rec = await night(db);
    expect([boardingOf(db, 'BKDECL01').cancellation_reason, boardingOf(db, 'BKDECL01_p1').cancellation_reason]).toEqual(['declined_on_site', 'declined_on_site']);
    expect([boardingOf(db, 'BKDECL01').booking_status, boardingOf(db, 'BKDECL01_p1').booking_status]).toEqual(['declined', 'declined']);
    expect(syncRow(db, 'BKDECL01').sync_status).toBe('archived');
    expect(changes(db).map((c) => [c.source, c.new_status, c.site_value])).toEqual([['page', 'declined', 'Declined'], ['page', 'declined', 'Declined']]);
    expect(rec.gone.map((g) => [g.external_id, g.reason, g.dogs])).toEqual([['BKDECL01', 'declined_on_site', 2]]);
    expect(rec.present).toEqual([]);
  });

  it('"Request canceled": cancelled as request_canceled_on_site', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKCANC01', ...IN_WINDOW);
    answers({ BKCANC01: pageWith('Request canceled') });
    await night(db);
    expect(boardingOf(db, 'BKCANC01').cancellation_reason).toBe('request_canceled_on_site');
  });

  it('a page that says Completed: written and logged, not cancelled, and not listed as "page still opens"', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKDONE01', ...IN_WINDOW);
    answers({ BKDONE01: pageWith('Completed') });
    const rec = await night(db);
    expect([boardingOf(db, 'BKDONE01').booking_status, boardingOf(db, 'BKDONE01').cancelled_at]).toEqual(['completed', null]);
    expect(rec.present).toEqual([]);
    expect(rec.statusChanges.map((c) => c.new_status)).toEqual(['completed']);
  });

  it('a page still Requested: nothing changes and it isn\'t listed as "page still opens"', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKREQU01', ...IN_WINDOW);
    answers({ BKREQU01: pageWith('Requested') });
    const rec = await night(db);
    expect([boardingOf(db, 'BKREQU01').booking_status, rec.present, changes(db)]).toEqual(['pending', [], []]);
  });

  it('a confirmed page missing from the calendar is still listed as "page still opens" (the schedule reader may be missing it)', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKCONF01', ...IN_WINDOW, { status: 'confirmed' });
    answers({ BKCONF01: pageWith(null) });
    const rec = await night(db);
    expect(rec.present).toEqual(['BKCONF01']);
  });

  it('a removed booking (302 → /schedule) keeps its reason appointment_archived', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKGONE01', ...IN_WINDOW, { status: 'confirmed' });
    answers({ BKGONE01: gone });
    const rec = await night(db);
    expect(rec.gone[0].reason).toBe('appointment_archived');
    expect(boardingOf(db, 'BKGONE01').cancellation_reason).toBe('appointment_archived');
  });

  it('a declined page counts toward the most that may be cancelled in one night (3)', async () => {
    const db = createFakeSupabase();
    for (const id of ['BKDECL11', 'BKDECL12', 'BKDECL13', 'BKDECL14']) booking(db, id, ...IN_WINDOW);
    answers({ BKDECL11: pageWith('Declined'), BKDECL12: pageWith('Declined'), BKDECL13: pageWith('Declined'), BKDECL14: pageWith('Declined') });
    const rec = await night(db);
    expect(rec.archived).toBe(0);
    expect(boardingOf(db, 'BKDECL11').cancelled_at).toBeNull();
    expect(rec.skipped).toBe('Reconciliation stopped: 4 bookings look removed (more than 3), nothing marked');
  });
});

// ─── The past-request sweep ──────────────────────────────────────────────────

// San Francisco 2026-12-01, 4:05pm (the cron's 00:05 UTC on 12-02)
const NOW = new Date('2026-12-02T00:05:00Z');
const past = (checkIn, checkOut) => [`${checkIn}T10:00:00+00:00`, `${checkOut}T10:15:00+00:00`];
const sweep = (db, opts = {}) => sweepPastRequests(db, { seenIds: new Set(), openedIds: new Set(), now: NOW, ...opts });

describe('REQ-111: the sweep opens past requests that left the calendar', () => {
  it('a request declined after it left the calendar is cancelled as declined_on_site, archived, logged and stamped', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP01', ...past('2026-11-24', '2026-11-28'));
    answers({ BKSWEP01: pageWith('Declined') });
    const out = await sweep(db);
    expect(boardingOf(db, 'BKSWEP01').cancellation_reason).toBe('declined_on_site');
    expect(syncRow(db, 'BKSWEP01').sync_status).toBe('archived');
    expect(changes(db).map((c) => [c.source, c.old_status, c.new_status])).toEqual([['sweep', 'pending', 'declined']]);
    expect(syncRow(db, 'BKSWEP01').status_checked_at).toBe(NOW.toISOString());
    expect(out.cancelled.map((c) => [c.external_id, c.reason, c.dogs])).toEqual([['BKSWEP01', 'declined_on_site', 1]]);
    expect(out.opened).toEqual(['BKSWEP01']);
  });

  it('a past request now Completed: completed, live, stamped', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP02', ...past('2026-11-20', '2026-11-29'));
    answers({ BKSWEP02: pageWith('Completed') });
    const out = await sweep(db);
    expect([boardingOf(db, 'BKSWEP02').booking_status, boardingOf(db, 'BKSWEP02').cancelled_at]).toEqual(['completed', null]);
    expect(out.changes.map((c) => c.new_status)).toEqual(['completed']);
  });

  it('a past request still Requested: unchanged, stamped so it waits 3 days', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP03', ...past('2026-11-24', '2026-11-28'));
    answers({ BKSWEP03: pageWith('Requested') });
    await sweep(db);
    expect([boardingOf(db, 'BKSWEP03').booking_status, syncRow(db, 'BKSWEP03').status_checked_at]).toEqual(['pending', NOW.toISOString()]);
  });

  it('a page that redirects to /schedule: cancelled as appointment_archived', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP04', ...past('2026-11-24', '2026-11-28'));
    answers({ BKSWEP04: gone });
    await sweep(db);
    expect(boardingOf(db, 'BKSWEP04').cancellation_reason).toBe('appointment_archived');
  });

  it('opens the newest URL the sync knows (its queue item\'s)', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP05', ...past('2026-11-24', '2026-11-28'));
    db._addQueueItem({ external_id: 'BKSWEP05', source_url: newUrl('BKSWEP05'), status: 'done' });
    answers({ BKSWEP05: pageWith('Requested') });
    await sweep(db);
    expect(authenticatedFetch.mock.calls[0][0]).toBe(newUrl('BKSWEP05'));
    expect(authenticatedFetch.mock.calls[0][1]).toEqual({ redirect: 'manual' });
  });

  it('a two-dog request is opened once and both dogs follow', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSWEP06', ...past('2026-11-24', '2026-11-28'), { dogs: 2 });
    answers({ BKSWEP06: pageWith('Declined') });
    await sweep(db);
    expect(opened()).toEqual(['BKSWEP06']);
    expect(boardingOf(db, 'BKSWEP06_p1').cancellation_reason).toBe('declined_on_site');
  });

  describe('which bookings it opens', () => {
    it('only requests, unknown, declined or cancelled statuses: a confirmed or completed past stay is never opened', async () => {
      const db = createFakeSupabase();
      booking(db, 'BKCONF02', ...past('2026-11-24', '2026-11-28'), { status: 'confirmed' });
      booking(db, 'BKDONE02', ...past('2026-11-24', '2026-11-28'), { status: 'completed' });
      booking(db, 'BKUNKN01', ...past('2026-11-24', '2026-11-28'), { status: 'unknown' });
      booking(db, 'BKDECL02', ...past('2026-11-24', '2026-11-28'), { status: 'declined' });
      answers({ BKUNKN01: pageWith('Completed'), BKDECL02: pageWith('Declined') });
      await sweep(db);
      expect(opened().sort()).toEqual(['BKDECL02', 'BKUNKN01']);
    });

    it('a request whose stay hasn\'t ended yet is left to reconcile and the calendar', async () => {
      const db = createFakeSupabase();
      booking(db, 'BKSOON01', ...past('2026-11-30', '2026-12-03'));
      await sweep(db);
      expect(opened()).toEqual([]);
    });

    it('check-out 35 days ago is still opened; 36 days ago is not', async () => {
      const db = createFakeSupabase();
      booking(db, 'BKOLD035', ...past('2026-10-20', '2026-10-27'));
      booking(db, 'BKOLD036', ...past('2026-10-20', '2026-10-26'));
      answers({ BKOLD035: pageWith('Requested') });
      await sweep(db);
      expect(opened()).toEqual(['BKOLD035']);
    });

    it(`checked less than ${SWEEP_RECHECK_DAYS} days ago: skipped; ${SWEEP_RECHECK_DAYS} days ago: opened`, async () => {
      const db = createFakeSupabase();
      booking(db, 'BKCHK001', ...past('2026-11-24', '2026-11-28'), { checked: '2026-11-29T00:06:00Z' });
      booking(db, 'BKCHK002', ...past('2026-11-24', '2026-11-28'), { checked: '2026-11-29T00:05:00Z' });
      answers({ BKCHK002: pageWith('Requested') });
      await sweep(db);
      expect(opened()).toEqual(['BKCHK002']);
    });

    it('a booking seen on a page tonight, or opened by reconcile tonight, is not opened again', async () => {
      const db = createFakeSupabase();
      booking(db, 'BKSEEN01', ...past('2026-11-24', '2026-11-28'));
      booking(db, 'BKRECN01', ...past('2026-11-24', '2026-11-28'));
      await sweep(db, { seenIds: new Set(['BKSEEN01']), openedIds: new Set(['BKRECN01']) });
      expect(opened()).toEqual([]);
    });

    it('a cancelled request or an archived sync row is not opened', async () => {
      const db = createFakeSupabase();
      booking(db, 'BKCANC02', ...past('2026-11-24', '2026-11-28'));
      boardingOf(db, 'BKCANC02').cancelled_at = '2026-11-25T16:15:00Z';
      booking(db, 'BKARCH01', ...past('2026-11-24', '2026-11-28'));
      syncRow(db, 'BKARCH01').sync_status = 'archived';
      await sweep(db);
      expect(opened()).toEqual([]);
    });

    it(`at most ${SWEEP_MAX} a night, the oldest check-out first; the rest are counted as waiting`, async () => {
      const db = createFakeSupabase();
      const ids = ['BKMAX007', 'BKMAX001', 'BKMAX006', 'BKMAX002', 'BKMAX005', 'BKMAX003', 'BKMAX004'];
      for (const id of ids) booking(db, id, ...past('2026-11-01', `2026-11-1${id.slice(-1)}`));
      answers(Object.fromEntries(ids.map((id) => [id, pageWith('Requested')])));
      const out = await sweep(db);
      expect(opened()).toEqual(['BKMAX001', 'BKMAX002', 'BKMAX003', 'BKMAX004', 'BKMAX005']);
      expect(out.backlog).toBe(2);
    });
  });

  it('an unexpected answer (the login page) stops the sweep: nothing after it is opened', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSTOP01', ...past('2026-11-20', '2026-11-25'));
    booking(db, 'BKSTOP02', ...past('2026-11-20', '2026-11-26'));
    answers({ BKSTOP01: login, BKSTOP02: pageWith('Declined') });
    const out = await sweep(db);
    expect(opened()).toEqual(['BKSTOP01']);
    expect(out.stopped).toBe('Past-request check stopped: unexpected answer (HTTP 302) for BKSTOP01');
    expect(boardingOf(db, 'BKSTOP02').cancelled_at).toBeNull();
    expect(syncRow(db, 'BKSTOP01').status_checked_at).toBeNull();
  });

  it('past its time budget it opens nothing more, and says how many wait', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKTIME01', ...past('2026-11-20', '2026-11-25'));
    const out = await sweep(db, { deadline: Date.now() - 1 });
    expect(opened()).toEqual([]);
    expect(out.backlog).toBe(1);
  });

  it('a 429 ends the run (SiteThrottled is thrown)', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKTHRO01', ...past('2026-11-20', '2026-11-25'));
    authenticatedFetch.mockRejectedValue(new SiteThrottled(429, url('BKTHRO01')));
    await expect(sweep(db)).rejects.toBeInstanceOf(SiteThrottled);
  });

  it('a failed cancel is undone, counted as an error, and the next booking is still opened', async () => {
    const db = createFakeSupabase({ failOn: (table, op, filters) => (table === 'sync_appointments' && op === 'update'
      && filters.some(([, f, v]) => f === 'external_id' && v === 'BKFAIL01') ? { message: 'boom' } : null) });
    booking(db, 'BKFAIL01', ...past('2026-11-20', '2026-11-25'));
    booking(db, 'BKFAIL02', ...past('2026-11-20', '2026-11-26'));
    answers({ BKFAIL01: pageWith('Declined'), BKFAIL02: pageWith('Requested') });
    const out = await sweep(db);
    expect(boardingOf(db, 'BKFAIL01').cancelled_at).toBeNull();
    expect(out.errors).toBe(1);
    expect(opened()).toEqual(['BKFAIL01', 'BKFAIL02']);
  });
});

// ─── The nightly alert ───────────────────────────────────────────────────────

describe('REQ-111: the nightly alert says what changed pay', () => {
  const base = { mode: 'live', candidates: 0, present: [], gone: [], archived: 0, restores: [], skipped: null, errors: 0 };
  const sent = () => alertAndLog.mock.calls[0]?.[2];
  const lines = () => sent().split('\n').slice(1);

  it('a quiet night (no change that touches pay) still sends nothing', async () => {
    const status = { changes: [{ external_id: 'BKQUIET1', old_status: 'confirmed', new_status: 'completed', live: true }], conflicts: [], unknown: [], guard: null, started: [], sweep: { cancelled: [], backlog: 0, stopped: null, errors: 0 } };
    expect(await alertReconcile({}, { ...base, status })).toBeNull();
  });

  it('a declined booking cancelled tonight says so', async () => {
    await alertReconcile({}, { ...base, gone: [{ external_id: 'BKDECL01', service_type: '11/24-28', pet_name: 'Dog A', check_in_datetime: '2026-11-24T10:00:00+00:00', check_out_datetime: '2026-11-28T10:15:00+00:00', dogs: 1, reason: 'declined_on_site' }] });
    expect(lines()).toEqual(['• Cancelled BKDECL01 "11/24-28" (Dog A), 11/24 → 11/28, 1 dog(s): declined on the booking site']);
  });

  it('every line #399 adds, in order', async () => {
    const status = {
      changes: [
        { external_id: 'BKINTO01', old_status: 'pending', new_status: 'completed', live: true },
        { external_id: 'BKINTO01', old_status: 'pending', new_status: 'completed', live: true },
        { external_id: 'BKOUT001', old_status: 'confirmed', new_status: 'pending', live: true },
      ],
      conflicts: ['BKCONF01'],
      unknown: [{ external_id: 'BKUNKN01', code: 9 }],
      guard: { count: 7 },
      started: [{ external_id: 'BKREQ001', arrival: '2026-11-30', departure: '2026-12-03', final: false }, { external_id: 'BKREQ002', arrival: '2026-10-20', departure: '2026-10-27', final: true }],
      sweep: { cancelled: [{ external_id: 'BKSWEP01', service_type: 't', pet_name: null, check_in_datetime: '2026-11-24T10:00:00+00:00', check_out_datetime: '2026-11-28T10:15:00+00:00', dogs: 1, reason: 'declined_on_site' }], backlog: 2, stopped: 'Past-request check stopped: x', errors: 1 },
    };
    await alertReconcile({}, { ...base, status });
    expect(lines()).toEqual([
      '• Now counted in pay: BKINTO01 (pending → completed)',
      '• No longer counted in pay: BKOUT001 (confirmed → pending)',
      '• Status unknown, not counted in pay until mapped: BKUNKN01 (calendar code 9)',
      '• Two different calendar codes in one scan, status not changed: BKCONF01',
      '• Not applied: 7 bookings would leave pay tonight, check the calendar parser',
      '• Cancelled BKSWEP01 "t", 11/24 → 11/28, 1 dog(s): declined on the booking site',
      '• 2 past request(s) wait for tomorrow\'s check',
      '• Past-request check stopped: x',
      '• 1 error(s) in the past-request check: see the schedule cron\'s log',
      '• Request BKREQ001 (11/30 → 12/3) has started but is still Requested on the site: not counted in pay until the site shows it in progress or completed',
      '• Request BKREQ002 (10/20 → 10/27) was never confirmed on the site: left out of pay. Fix it on the booking site if the dog stayed',
    ]);
  });
});

// Stryker survivors on the first build: each names a rule the tests above didn't pin
describe('REQ-111: edges of reconcile\'s page read and the sweep', () => {
  it('reconcile lists every booking it opened (the sweep skips them)', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKOPEN01', ...IN_WINDOW);
    booking(db, 'BKOPEN02', ...IN_WINDOW, { status: 'confirmed' });
    answers({ BKOPEN01: pageWith('Requested'), BKOPEN02: gone });
    expect((await night(db)).opened.sort()).toEqual(['BKOPEN01', 'BKOPEN02']);
  });

  it('report-only nights write no status from a page', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKREPT01', ...IN_WINDOW);
    answers({ BKREPT01: pageWith('Completed') });
    await reconcileScheduleWindow(db, { seenIds: new Set(), appointments: [], pageDates: PAGES, pageCounts: [12, 9], now: new Date('2026-10-27T12:00:00Z') });
    expect([boardingOf(db, 'BKREPT01').booking_status, changes(db)]).toEqual(['pending', []]);
  });

  it('reconcile: a status that can\'t be written is counted as an error, and the night goes on', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'booking_status_changes' && op === 'insert' ? { message: 'db down' } : null) });
    booking(db, 'BKERRS01', ...IN_WINDOW);
    answers({ BKERRS01: pageWith('Completed') });
    expect((await night(db)).errors).toBe(1);
  });

  it('sweep: a page that redirects writes no status, only the cancel', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKGONE09', ...past('2026-11-24', '2026-11-28'));
    answers({ BKGONE09: gone });
    const out = await sweep(db);
    expect([changes(db), out.changes, boardingOf(db, 'BKGONE09').booking_status]).toEqual([[], [], 'pending']);
  });

  it('sweep: a two-dog booking is ordered by its earliest check-out', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKORDR01', ...past('2026-11-20', '2026-11-22'));
    booking(db, 'BKORDR02', ...past('2026-11-20', '2026-11-25'), { dogs: 2 });
    boardingOf(db, 'BKORDR02').departure_datetime = '2026-11-21T10:15:00+00:00';
    answers({ BKORDR01: pageWith('Requested'), BKORDR02: pageWith('Requested') });
    await sweep(db);
    expect(opened()).toEqual(['BKORDR02', 'BKORDR01']);
  });

  it('sweep: the same check-out day opens in booking-ID order', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKTIEB02', ...past('2026-11-20', '2026-11-22'));
    booking(db, 'BKTIEB01', ...past('2026-11-20', '2026-11-22'));
    answers({ BKTIEB01: pageWith('Requested'), BKTIEB02: pageWith('Requested') });
    await sweep(db);
    expect(opened()).toEqual(['BKTIEB01', 'BKTIEB02']);
  });

  it('sweep: a page that can\'t be opened (not a 429) stops the sweep with an error', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKNETE01', ...past('2026-11-20', '2026-11-22'));
    authenticatedFetch.mockRejectedValue(new Error('socket hang up'));
    const out = await sweep(db);
    expect([out.errors, out.stopped]).toEqual([1, "Past-request check stopped: BKNETE01 couldn't be opened (socket hang up)"]);
  });

  it('sweep: the requests can\'t be read: a stop and an error, nothing opened', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'boardings' && op === 'select' ? { message: 'db down' } : null) });
    const out = await sweep(db);
    expect([out.errors, out.stopped, opened()]).toEqual([1, "Past-request check stopped: the requests to check couldn't be read (db down)", []]);
  });

  it('sweep: the sync rows can\'t be read: a stop and an error', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'sync_appointments' && op === 'select' ? { message: 'db down' } : null) });
    booking(db, 'BKROWE01', ...past('2026-11-20', '2026-11-22'));
    const out = await sweep(db);
    expect([out.errors, out.stopped]).toEqual([1, "Past-request check stopped: the requests to check couldn't be read (db down)"]);
  });

  it('sweep: a stamp that can\'t be saved is not an error (it is just opened again sooner)', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'sync_appointments' && op === 'update' ? { message: 'db down' } : null) });
    booking(db, 'BKSTMP01', ...past('2026-11-20', '2026-11-22'));
    answers({ BKSTMP01: pageWith('Requested') });
    expect((await sweep(db)).errors).toBe(0);
  });

  it('sweep: nothing to look at opens nothing and returns quietly', async () => {
    const db = createFakeSupabase();
    expect(await sweep(db)).toEqual({ opened: [], changes: [], cancelled: [], backlog: 0, stopped: null, errors: 0 });
  });
});

describe('REQ-111: the night\'s status report, as the alert reads it', () => {
  const emptySweep = { opened: [], changes: [], cancelled: [], backlog: 0, stopped: null, errors: 0 };
  const calendar = (extra = {}) => ({ changes: [], conflicts: [], unknown: [], guard: null, ...extra });
  const change = (external_id, new_status, source, site_value) => ({ external_id, old_status: 'pending', new_status, source, site_value, live: true });

  it('joins the calendar\'s, reconcile\'s and the sweep\'s changes, in that order', async () => {
    const db = createFakeSupabase();
    const out = await statusReport(db, {
      calendar: calendar({ changes: [change('BKCAL001', 'completed', 'calendar', '6')] }),
      reconcile: { statusChanges: [change('BKREC001', 'completed', 'page', 'Completed')] },
      sweep: { ...emptySweep, changes: [change('BKSWP001', 'completed', 'sweep', 'Completed')] },
      now: NOW,
    });
    expect(out.changes.map((c) => c.external_id)).toEqual(['BKCAL001', 'BKREC001', 'BKSWP001']);
    expect(out.errors).toBe(0);
  });

  it('an unknown page text from reconcile or the sweep is listed with its text, after the calendar\'s codes', async () => {
    const db = createFakeSupabase();
    const out = await statusReport(db, {
      calendar: calendar({ unknown: [{ external_id: 'BKCAL002', code: 9 }] }),
      reconcile: { statusChanges: [change('BKREC002', 'unknown', 'page', 'On hold'), change('BKREC003', 'completed', 'page', 'Completed')] },
      sweep: { ...emptySweep, changes: [change('BKSWP002', 'unknown', 'sweep', 'Paused')] },
      now: NOW,
    });
    expect(out.unknown).toEqual([{ external_id: 'BKCAL002', code: 9 }, { external_id: 'BKREC002', text: 'On hold' }, { external_id: 'BKSWP002', text: 'Paused' }]);
  });

  it('lists started requests, and counts an error if they can\'t be read or the calendar step failed', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKSTRT01', ...past('2026-11-30', '2026-12-03'));
    const ok = await statusReport(db, { calendar: calendar(), reconcile: { statusChanges: [] }, sweep: emptySweep, now: NOW });
    expect(ok.started.map((r) => r.external_id)).toEqual(['BKSTRT01']);
    const bad = createFakeSupabase({ failOn: (t, op) => (t === 'boardings' && op === 'select' ? { message: 'db down' } : null) });
    const out = await statusReport(bad, { calendar: calendar({ error: 'x' }), reconcile: { statusChanges: [] }, sweep: emptySweep, now: NOW });
    expect([out.errors, out.started]).toEqual([2, []]);
  });

  it('a calendar step that throws is reported, not fatal', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'boardings' && op === 'select' ? { message: 'db down' } : null) });
    expect(await applyCalendarCodes(db, [{ external_id: 'BKCAL003', appointment_date: '2026-11-27', status: 6 }]))
      .toEqual({ changes: [], conflicts: [], unknown: [], guard: null, error: "the boardings on the scanned days couldn't be read: db down" });
  });

  it('the alert names a cancelled request, an unknown page text and status errors', async () => {
    const base = { mode: 'live', candidates: 0, present: [], gone: [], archived: 0, restores: [], skipped: null, errors: 0 };
    await alertReconcile({}, { ...base,
      gone: [{ external_id: 'BKCANC09', service_type: 't', pet_name: null, check_in_datetime: '2026-11-24T10:00:00+00:00', check_out_datetime: '2026-11-28T10:15:00+00:00', dogs: 1, reason: 'request_canceled_on_site' }],
      status: { changes: [], conflicts: [], unknown: [{ external_id: 'BKUNKN09', text: 'On hold' }], guard: null, started: [], sweep: emptySweep, errors: 2 },
    });
    expect(alertAndLog.mock.calls[0][2].split('\n').slice(1)).toEqual([
      '• Cancelled BKCANC09 "t", 11/24 → 11/28, 1 dog(s): request canceled on the booking site',
      '• Status unknown, not counted in pay until mapped: BKUNKN09 (page says "On hold")',
      "• 2 error(s) reading booking statuses: see the schedule cron's log",
    ]);
  });

  it('an old row with no status reads as confirmed in a pay line', async () => {
    const base = { mode: 'live', candidates: 0, present: [], gone: [], archived: 0, restores: [], skipped: null, errors: 0 };
    await alertReconcile({}, { ...base, status: { changes: [{ external_id: 'BKNULL01', old_status: null, new_status: 'declined', live: true }], conflicts: [], unknown: [], guard: null, started: [], sweep: emptySweep } });
    expect(alertAndLog.mock.calls[0][2].split('\n')[1]).toBe('• No longer counted in pay: BKNULL01 (confirmed → declined)');
  });
});

describe('REQ-111: reconcile with writeStatus: false (Sync Now), and the sweep\'s cap and order', () => {
  it('reconcile without status writes: a Completed page writes nothing, a Declined page is still cancelled', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKNOWR01', ...IN_WINDOW);
    booking(db, 'BKNOWR02', ...IN_WINDOW);
    answers({ BKNOWR01: pageWith('Completed'), BKNOWR02: pageWith('Declined') });
    const { reconcileArchivedAppointments } = await import('../../lib/scraper/reconcile.js');
    await reconcileArchivedAppointments(db, new Set(), new Date('2026-10-26T00:00:00Z'), new Date('2026-11-08T00:00:00Z'), { writeStatus: false });
    expect([boardingOf(db, 'BKNOWR01').booking_status, boardingOf(db, 'BKNOWR02').cancellation_reason, changes(db)]).toEqual(['pending', 'declined_on_site', []]);
  });

  it('reconcile: a cancel that fails leaves the status as it was (cancel first, then the status)', async () => {
    const db = createFakeSupabase({ failOn: (t, op) => (t === 'sync_appointments' && op === 'update' ? { message: 'boom' } : null) });
    booking(db, 'BKFIRS01', ...IN_WINDOW);
    answers({ BKFIRS01: pageWith('Declined') });
    await night(db);
    expect([boardingOf(db, 'BKFIRS01').booking_status, boardingOf(db, 'BKFIRS01').cancelled_at, changes(db)]).toEqual(['pending', null, []]);
  });

  it('sweep: more than 3 removed pages: none of those cancelled, a declined one still is, and it says so', async () => {
    const db = createFakeSupabase();
    const ids = ['BKCAPG01', 'BKCAPG02', 'BKCAPG03', 'BKCAPG04'];
    for (const id of ids) booking(db, id, ...past('2026-11-20', '2026-11-22'));
    booking(db, 'BKCAPD01', ...past('2026-11-20', '2026-11-23'));
    answers({ ...Object.fromEntries(ids.map((id) => [id, gone])), BKCAPD01: pageWith('Declined') });
    const out = await sweep(db);
    expect(ids.map((id) => boardingOf(db, id).cancelled_at)).toEqual([null, null, null, null]);
    expect(boardingOf(db, 'BKCAPD01').cancellation_reason).toBe('declined_on_site');
    expect(out.stopped).toBe('Past-request check: 4 bookings look removed (more than 3), none of those cancelled');
  });

  it('sweep: exactly 3 removed pages are cancelled', async () => {
    const db = createFakeSupabase();
    const ids = ['BKCAP301', 'BKCAP302', 'BKCAP303'];
    for (const id of ids) booking(db, id, ...past('2026-11-20', '2026-11-22'));
    answers(Object.fromEntries(ids.map((id) => [id, gone])));
    const out = await sweep(db);
    expect(ids.map((id) => boardingOf(db, id).cancellation_reason)).toEqual(['appointment_archived', 'appointment_archived', 'appointment_archived']);
    expect(out.stopped).toBeNull();
  });

  it('sweep: pages read before an unexpected answer are still acted on', async () => {
    const db = createFakeSupabase();
    booking(db, 'BKBEFR01', ...past('2026-11-20', '2026-11-21'));
    booking(db, 'BKBEFR02', ...past('2026-11-20', '2026-11-22'));
    answers({ BKBEFR01: pageWith('Declined'), BKBEFR02: login });
    await sweep(db);
    expect(boardingOf(db, 'BKBEFR01').cancellation_reason).toBe('declined_on_site');
  });

  it('readEventStatus: an empty status block reads unknown', async () => {
    const { readEventStatus } = await import('../../lib/scraper/bookingStatus.js');
    expect(readEventStatus('<div class="event-status"><div class="field-value"></div></div>')).toEqual({ status: 'unknown', text: '' });
  });
});
