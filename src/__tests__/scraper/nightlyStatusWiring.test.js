/**
 * #399 wiring in the nightly scan (runScheduleSync with reconcile): tonight's calendar codes are
 * applied, the sweep skips what reconcile opened and gets a time budget, a 429 in the sweep still
 * sends the alert for what reconcile already did, and detail reads' changes reach the alert.
 * Boundaries faked: the booking site (pages), Supabase (in-memory), the alert. Booking IDs are synthetic.
 * @requirements REQ-111
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../lib/scraper/siteAccess.js', async (importOriginal) => ({ ...(await importOriginal()), getSiteSession: vi.fn(async () => 'session=abc') }));
vi.mock('../../lib/scraper/auth.js', async (importOriginal) => ({ ...(await importOriginal()), setSession: vi.fn(), authenticatedFetch: vi.fn() }));
vi.mock('../../lib/scraper/syncSettingsRow.js', () => ({ readSettingsRow: vi.fn(async () => null) }));
vi.mock('../../lib/scraper/syncQueue.js', async (importOriginal) => ({
  ...(await importOriginal()), enqueue: vi.fn(async () => 'queued'), getQueueDepth: vi.fn(async () => 0), requeueForRestore: vi.fn(),
}));
vi.mock('../../lib/scraper/daytimeSchedule.js', async (importOriginal) => ({
  ...(await importOriginal()),
  parseDaytimeSchedulePageDetailed: vi.fn(() => ({ rows: [{ external_id: 'BKCALW01', appointment_date: '2026-11-30', status: 6 }], skipped: 0 })),
  saveDaytimePage: vi.fn(async (_db, page) => ({ upserted: page.rows.length, marked: 0, held: [], errors: 0 })),
}));
vi.mock('../../lib/scraper/bookingStatus.js', async (importOriginal) => ({
  ...(await importOriginal()),
  applyCalendarStatuses: vi.fn(async () => ({ changes: [], conflicts: [], unknown: [], guard: null })),
}));
vi.mock('../../lib/scraper/reconcile.js', async (importOriginal) => ({
  ...(await importOriginal()),
  reconcileArchivedAppointments: vi.fn(),
  sweepPastRequests: vi.fn(),
}));
vi.mock('../../lib/alertKate.js', () => ({ alertAndLog: vi.fn(async () => true) }));

import { runScheduleSync, recentDetailChanges, SWEEP_BUDGET_MS } from '../../lib/scraper/syncRunner.js';
import { authenticatedFetch, SiteThrottled } from '../../lib/scraper/auth.js';
import { applyCalendarStatuses } from '../../lib/scraper/bookingStatus.js';
import { reconcileArchivedAppointments, sweepPastRequests } from '../../lib/scraper/reconcile.js';
import { alertAndLog } from '../../lib/alertKate.js';
import { createFakeSupabase } from './fakeSupabase.js';

// One boarding on every week page, so the scan isn't empty and both pages count for reconcile
const PAGE = '<html><body><a href="/schedule/a/BKSEEN01/1795514400" class="day-event"><span class="day-event-title">11/30-12/2</span></a></body></html>';
const emptySweep = { opened: [], changes: [], cancelled: [], backlog: 0, stopped: null, errors: 0 };
const NOW = new Date('2026-12-02T00:05:00Z');
const goneDeclined = { external_id: 'BKDECL01', service_type: 't', pet_name: null, check_in_datetime: '2026-12-01T10:00:00+00:00', check_out_datetime: '2026-12-03T10:00:00+00:00', dogs: 1, reason: 'declined_on_site' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockResolvedValue({ ok: true, status: 200, text: async () => PAGE });
  reconcileArchivedAppointments.mockResolvedValue({ archived: 1, warnings: 0, errors: 0, skipped: null, candidates: 1, gone: [goneDeclined], present: [], opened: ['BKDECL01'], statusChanges: [] });
  sweepPastRequests.mockResolvedValue(emptySweep);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('REQ-111: the nightly scan\'s status steps', () => {
  it('applies the calendar codes from tonight\'s pages', async () => {
    await runScheduleSync(createFakeSupabase(), { reconcile: true, now: NOW });
    expect(applyCalendarStatuses).toHaveBeenCalledTimes(1);
    expect(applyCalendarStatuses.mock.calls[0][1][0]).toEqual({ external_id: 'BKCALW01', appointment_date: '2026-11-30', status: 6 });
  });

  it('the sweep skips what was seen and what reconcile opened, with a 180 s budget from the run\'s start', async () => {
    await runScheduleSync(createFakeSupabase(), { reconcile: true, now: NOW });
    const opts = sweepPastRequests.mock.calls[0][1];
    expect([[...opts.seenIds], [...opts.openedIds], opts.now]).toEqual([['BKSEEN01'], ['BKDECL01'], NOW]);
    expect(opts.deadline).toBe(NOW.getTime() + SWEEP_BUDGET_MS);
    expect(SWEEP_BUDGET_MS).toBe(180_000);
  });

  it('a check-only scan (the Integration Check) applies no codes and opens nothing', async () => {
    await runScheduleSync(createFakeSupabase(), { reconcile: false, now: NOW });
    expect([applyCalendarStatuses.mock.calls.length, sweepPastRequests.mock.calls.length]).toEqual([0, 0]);
  });

  it('a 429 in the sweep still sends the alert for what reconcile cancelled, then ends the run', async () => {
    sweepPastRequests.mockRejectedValue(new SiteThrottled(429));
    await expect(runScheduleSync(createFakeSupabase(), { reconcile: true, now: NOW })).rejects.toBeInstanceOf(SiteThrottled);
    const lines = alertAndLog.mock.calls[0][2].split('\n');
    expect(lines).toContain('• Cancelled BKDECL01 "t", 12/1 → 12/3, 1 dog(s): declined on the booking site');
    expect(lines).toContain('• Past-request check stopped: the booking site answered 429; the run ended');
  });

  it('another error in the sweep also sends the alert first, then fails the run', async () => {
    sweepPastRequests.mockRejectedValue(new Error('boom'));
    await expect(runScheduleSync(createFakeSupabase(), { reconcile: true, now: NOW })).rejects.toThrow('boom');
    expect(alertAndLog.mock.calls[0][2].split('\n')).toContain('• Past-request check stopped: it failed (boom); the run ended');
  });

  it('a detail read\'s change since the last night is in the alert', async () => {
    const db = createFakeSupabase();
    const b = db._addBoarding({ external_id: 'BKDETL01', cancelled_at: null, booking_status: 'declined' });
    db._mockData.booking_status_changes.push({ external_id: 'BKDETL01', boarding_id: b.id, old_status: 'confirmed', new_status: 'declined', source: 'detail', site_value: 'Declined', seen_at: '2026-12-01T00:15:00Z' });
    reconcileArchivedAppointments.mockResolvedValue({ archived: 0, warnings: 0, errors: 0, skipped: null, candidates: 0, gone: [], present: [], opened: [], statusChanges: [] });
    await runScheduleSync(db, { reconcile: true, now: NOW });
    expect(alertAndLog.mock.calls[0][2].split('\n')).toContain('• No longer counted in pay: BKDETL01 (confirmed → declined)');
  });
});

describe('REQ-111: recentDetailChanges', () => {
  const add = (db, boardingId, seen_at, source = 'detail') => db._mockData.booking_status_changes.push({
    external_id: 'BKDETL02', boarding_id: boardingId, old_status: 'pending', new_status: 'completed', source, site_value: 'Completed', seen_at,
  });

  it('reads detail changes from the last 24 hours only, marking a cancelled boarding\'s as not live', async () => {
    const db = createFakeSupabase();
    const live = db._addBoarding({ external_id: 'BKDETL02', cancelled_at: null });
    const gone = db._addBoarding({ external_id: 'BKDETL02_p1', cancelled_at: '2026-11-30T00:00:00Z' });
    add(db, live.id, '2026-12-01T00:05:00Z');
    add(db, gone.id, '2026-12-01T12:00:00Z');
    add(db, live.id, '2026-12-01T00:04:59Z');
    add(db, live.id, '2026-12-01T12:00:00Z', 'calendar');
    const out = await recentDetailChanges(db, NOW);
    expect(out.map((c) => [c.boarding_id, c.live])).toEqual([[live.id, true], [gone.id, false]]);
  });

  it('none: no boardings read', async () => {
    expect(await recentDetailChanges(createFakeSupabase(), NOW)).toEqual([]);
  });

  it('a change whose boarding was deleted is not live', async () => {
    const db = createFakeSupabase();
    add(db, null, '2026-12-01T12:00:00Z');
    expect((await recentDetailChanges(db, NOW))[0].live).toBe(false);
  });

  it('a read error throws', async () => {
    const db = createFakeSupabase({ failOn: (t) => (t === 'booking_status_changes' ? { message: 'db down' } : null) });
    await expect(recentDetailChanges(db, NOW)).rejects.toThrow("recent detail status changes couldn't be read: db down");
  });
});
