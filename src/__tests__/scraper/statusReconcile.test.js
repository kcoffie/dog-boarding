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

import { reconcileScheduleWindow, alertReconcile } from '../../lib/scraper/syncRunner.js';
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
  it('the Corky case: a past request now Declined is cancelled as declined_on_site, archived, logged and stamped', async () => {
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
