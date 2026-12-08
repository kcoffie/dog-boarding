/**
 * syncRunner tests — pure helpers and key runner branches.
 *
 * Pure functions (buildWeekUrl, advanceCursor, parseScheduleHtml) are tested
 * directly. Runner functions (runScheduleSync, runDetailSync) are tested via
 * mocked dependencies to cover critical branches without network calls.
 *
 * @requirements REQ-109
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildWeekUrl, advanceCursor, parseScheduleHtml, runScheduleSync, runDetailSync } from '../../lib/scraper/syncRunner.js';

// ─── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../../lib/scraper/auth.js', async (importOriginal) => ({
  SiteThrottled: (await importOriginal()).SiteThrottled,
  setSession: vi.fn(),
  authenticatedFetch: vi.fn(),
}));

vi.mock('../../lib/scraper/siteAccess.js', async (importOriginal) => ({
  SiteAccessError: (await importOriginal()).SiteAccessError,
  getSiteSession: vi.fn(),
  clearSiteSession: vi.fn(),
}));

vi.mock('../../lib/scraper/syncQueue.js', () => ({
  enqueue: vi.fn(),
  dequeueOne: vi.fn(),
  markDone: vi.fn(),
  markFailed: vi.fn(),
  resetStuck: vi.fn(),
  getQueueDepth: vi.fn(),
}));

// The parse and the database save are faked; which days a page judges and the redirect rule are real
vi.mock('../../lib/scraper/daytimeSchedule.js', async (importOriginal) => ({
  ...(await importOriginal()),
  parseDaytimeSchedulePageDetailed: vi.fn(() => ({ rows: [], skipped: 0 })),
  saveDaytimePage: vi.fn(async () => ({ upserted: 0, marked: 0, held: [], errors: 0 })),
}));

vi.mock('../../lib/scraper/extraction.js', async (importOriginal) => ({
  fetchAppointmentDetails: vi.fn(),
  nameFromTitle: (await importOriginal()).nameFromTitle,
}));

vi.mock('../../lib/scraper/mapping.js', () => ({
  mapAndSaveAppointment: vi.fn(),
}));

vi.mock('../../lib/scraper/forms.js', () => ({
  fetchAndStoreBoardingForm: vi.fn(), formJobPetMatches: vi.fn(async () => true),
}));

import { setSession, authenticatedFetch, SiteThrottled } from '../../lib/scraper/auth.js';
import { getSiteSession, clearSiteSession, SiteAccessError } from '../../lib/scraper/siteAccess.js';
import { enqueue, dequeueOne, markDone, markFailed, resetStuck, getQueueDepth } from '../../lib/scraper/syncQueue.js';
import { parseDaytimeSchedulePageDetailed, saveDaytimePage } from '../../lib/scraper/daytimeSchedule.js';
import { fetchAppointmentDetails } from '../../lib/scraper/extraction.js';
import { mapAndSaveAppointment } from '../../lib/scraper/mapping.js';
import { fetchAndStoreBoardingForm, formJobPetMatches } from '../../lib/scraper/forms.js';

// ─── Minimal supabase mock ─────────────────────────────────────────────────────

function makeMockSupabase() {
  return {
    from: () => ({
      select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
      update: () => ({ eq: () => Promise.resolve({ error: null }) }),
      insert: () => Promise.resolve({ error: null }),
    }),
  };
}

// ─── buildWeekUrl ─────────────────────────────────────────────────────────────

describe('buildWeekUrl', () => {
  it('builds the correct schedule URL for a given date', () => {
    const date = new Date(2026, 2, 20); // March 20, 2026 (month is 0-indexed)
    const url = buildWeekUrl(date);
    expect(url).toMatch(/\/schedule\/days-7\/2026\/3\/20$/);
  });

  it('omits leading zeros from month and day (AGYD URL format)', () => {
    const date = new Date(2026, 0, 5); // January 5
    const url = buildWeekUrl(date);
    expect(url).toMatch(/\/schedule\/days-7\/2026\/1\/5$/);
  });
});

// ─── advanceCursor ────────────────────────────────────────────────────────────

describe('advanceCursor', () => {
  it('advances the cursor by exactly 7 days', () => {
    const cursor = new Date(2026, 2, 1); // March 1
    const next = advanceCursor(cursor);
    expect(next.getDate()).toBe(8);
    expect(next.getMonth()).toBe(2); // still March
  });

  it('wraps back to today when the cursor would exceed today + 56 days', () => {
    const farFuture = new Date();
    farFuture.setDate(farFuture.getDate() + 60); // 60 days out, beyond 8-week window
    const next = advanceCursor(farFuture);
    const today = new Date();
    // next should be approximately today (within same day)
    expect(next.toDateString()).toBe(today.toDateString());
  });

  it('does NOT wrap when cursor is within the 8-week window', () => {
    const withinWindow = new Date();
    withinWindow.setDate(withinWindow.getDate() + 14); // 2 weeks out
    const next = advanceCursor(withinWindow);
    const expected = new Date(withinWindow);
    expected.setDate(expected.getDate() + 7);
    expect(next.toDateString()).toBe(expected.toDateString());
  });
});

// ─── parseScheduleHtml ────────────────────────────────────────────────────────

describe('parseScheduleHtml', () => {
  it('returns empty array for HTML with no schedule links', () => {
    expect(parseScheduleHtml('<html><body>no links</body></html>')).toEqual([]);
  });

  it('extracts id, title, petName, and petIds from a schedule link', () => {
    const html = `
      <a href="/schedule/a/C63QgY32/1742342400" class="day-event">
        <span class="day-event-title">Buddy Boarding</span>
        <span class="event-pet" data-pet="10008">Buddy</span>
        <div class="event-pet-wrapper" data-pet="10008"></div>
      </a>
    `;
    const results = parseScheduleHtml(html);
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('C63QgY32');
    expect(results[0].title).toBe('Buddy Boarding');
    expect(results[0].petName).toBe('Buddy');
    expect(results[0].petIds).toContain('10008');
    expect(results[0].url).toContain('/schedule/a/C63QgY32/');
  });

  it('deduplicates appointments with the same id', () => {
    const link = `<a href="/schedule/a/DUPEID/111"><span class="day-event-title">Buddy</span></a>`;
    const html = link + link; // same id twice
    const results = parseScheduleHtml(html);
    expect(results).toHaveLength(1);
  });
});

// ─── runScheduleSync — session_failed branch ──────────────────────────────────

describe('runScheduleSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getQueueDepth.mockResolvedValue(0);
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 0 });
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [], skipped: 0 });
  });

  it('returns action=session_failed when getSiteSession throws', async () => {
    getSiteSession.mockRejectedValue(new Error('No credentials configured'));
    const result = await runScheduleSync(makeMockSupabase());
    expect(result.action).toBe('session_failed');
    expect(result.error).toMatch(/No credentials/);
    expect(result.pagesScanned).toBe(0);
  });

  it('returns action=session_cleared when SESSION_EXPIRED is detected on page fetch', async () => {
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    // authenticatedFetch returns a response whose text includes login/password markers
    authenticatedFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('<html>login password</html>'),
    });
    // supabase mock needs to support getCursorDate (single) and clearSiteSession calls
    const supabase = {
      from: () => ({
        select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        insert: () => Promise.resolve({ error: null }),
        delete: () => ({ eq: () => Promise.resolve({ error: null }) }),
      }),
    };
    clearSiteSession.mockResolvedValue(undefined);
    const result = await runScheduleSync(supabase);
    expect(result.action).toBe('session_cleared');
    expect(clearSiteSession).toHaveBeenCalledTimes(1);
  });

  /** @requirements REQ-109 */
  it('0 appointments across every page fails the scan before queueing (#324)', async () => {
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    // Return HTML with no matching appointment links
    authenticatedFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('<html><body>empty schedule</body></html>'),
    });
    const supabase = {
      from: (table) => {
        if (table === 'sync_settings') {
          return {
            select: () => ({
              order: () => ({ limit: () => ({
                maybeSingle: () => Promise.resolve({ data: { id: '1', schedule_cursor_date: '2026-03-01' }, error: null }),
              }) }),
            }),
            update: () => ({ eq: () => Promise.resolve({ error: null }) }),
            insert: () => Promise.resolve({ error: null }),
          };
        }
        return {
          select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          insert: () => Promise.resolve({ error: null }),
        };
      },
    };
    getQueueDepth.mockResolvedValue(0);
    const { enqueue } = await import('../../lib/scraper/syncQueue.js');
    await expect(runScheduleSync(supabase)).rejects.toThrow('The schedule showed 0 appointments');
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('enqueues a "PG 3/23-30" title appointment — PG boarding must NOT be filtered', async () => {
    // Regression test for #114/#115: \bpg\b was incorrectly blocking PG boarding appointments.
    // "PG 3/23-30" is a pack group BOARDING (Boarding Nights pricing), not daycare.
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    const pgHtml = `
      <a href="/schedule/a/C63QgJQ9/1742342400" class="day-event">
        <span class="day-event-title">PG 3/23-30</span>
        <span class="event-pet" data-pet="10008">Rocket</span>
      </a>
    `;
    authenticatedFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(pgHtml),
    });
    const { enqueue } = await import('../../lib/scraper/syncQueue.js');
    enqueue.mockResolvedValue(undefined);
    const supabase = {
      from: (table) => {
        if (table === 'sync_settings') {
          return {
            select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: { id: '1', schedule_cursor_date: '2026-03-01' }, error: null }) }) }) }),
            update: () => ({ eq: () => Promise.resolve({ error: null }) }),
            insert: () => Promise.resolve({ error: null }),
          };
        }
        return {
          select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          insert: () => Promise.resolve({ error: null }),
        };
      },
    };
    getQueueDepth.mockResolvedValue(0);
    const result = await runScheduleSync(supabase);
    expect(result.action).toBe('ok');
    expect(result.found).toBe(1);
    // Must be queued, not skipped
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ external_id: 'C63QgJQ9' }));
    expect(result.skipped).toBe(0);
  });

  it('enqueues "Boarding discounted nights for DC full-time" — mid-title DC must not be filtered', async () => {
    // Regression: C63QAAAA (Peanut, May 1–5 2026). The service name
    // "Boarding discounted nights for DC full-time" contains "DC" as a client tier
    // descriptor. The old /(d\/c|\bdc\b)/i pattern matched the mid-title "DC" word
    // and silently dropped this overnight boarding all day. Fix: anchor to ^(d\/c|dc)\b.
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    const html = `
      <a href="/schedule/a/C63QAAAA/1777629600" class="day-event">
        <span class="day-event-title">Boarding discounted nights for DC full-time</span>
        <span class="event-pet" data-pet="10006">Peanut</span>
      </a>
    `;
    authenticatedFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(html),
    });
    const { enqueue } = await import('../../lib/scraper/syncQueue.js');
    enqueue.mockResolvedValue(undefined);
    const supabase = {
      from: (table) => {
        if (table === 'sync_settings') {
          return {
            select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: { id: '1', schedule_cursor_date: '2026-03-01' }, error: null }) }) }) }),
            update: () => ({ eq: () => Promise.resolve({ error: null }) }),
            insert: () => Promise.resolve({ error: null }),
          };
        }
        return {
          select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          insert: () => Promise.resolve({ error: null }),
        };
      },
    };
    getQueueDepth.mockResolvedValue(0);
    const result = await runScheduleSync(supabase);
    expect(result.action).toBe('ok');
    expect(result.found).toBe(1);
    expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ external_id: 'C63QAAAA' }));
    expect(result.skipped).toBe(0);
  });

  it('skips "PT: T.W.TH" appointment — Part-Time daycare must not be enqueued as a boarding', async () => {
    // Regression: C63QgiVF (Rover, May 4 2026). "PT: T.W.TH" is a recurring
    // Part-Time daycare appointment using the /schedule/a/ URL format. Missing ^PT\b
    // in nonBoardingPatterns caused the integration check DOM scanner to flag it as
    // a boarding candidate and fire false "Missing from DB" alerts every run.
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    const html = `
      <a href="/schedule/a/C63QgiVF/1777975200" class="day-event">
        <span class="day-event-title">PT: T.W.TH</span>
        <span class="event-pet" data-pet="10007">Rover</span>
      </a>
    `;
    authenticatedFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(html),
    });
    const { enqueue } = await import('../../lib/scraper/syncQueue.js');
    enqueue.mockResolvedValue(undefined);
    const supabase = {
      from: (table) => {
        if (table === 'sync_settings') {
          return {
            select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: { id: '1', schedule_cursor_date: '2026-03-01' }, error: null }) }) }) }),
            update: () => ({ eq: () => Promise.resolve({ error: null }) }),
            insert: () => Promise.resolve({ error: null }),
          };
        }
        return {
          select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
          insert: () => Promise.resolve({ error: null }),
        };
      },
    };
    getQueueDepth.mockResolvedValue(0);
    const result = await runScheduleSync(supabase);
    expect(result.action).toBe('ok');
    expect(enqueue).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
  });
});

// ─── runDetailSync — key branches ─────────────────────────────────────────────

describe('runDetailSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSiteSession.mockResolvedValue('session=abc');
    setSession.mockReturnValue(undefined);
    resetStuck.mockResolvedValue(0);
    getQueueDepth.mockResolvedValue(0);
  });

  it('returns action=session_failed when getSiteSession throws', async () => {
    getSiteSession.mockRejectedValue(new Error('Auth failed'));
    const result = await runDetailSync(makeMockSupabase());
    expect(result.action).toBe('session_failed');
    expect(result.error).toMatch(/Auth failed/);
  });

  it('returns action=idle when queue is empty', async () => {
    dequeueOne.mockResolvedValue(null);
    const result = await runDetailSync(makeMockSupabase());
    expect(result.action).toBe('idle');
  });

  it('calls resetStuck when runResetStuck is true (default)', async () => {
    dequeueOne.mockResolvedValue(null);
    await runDetailSync(makeMockSupabase());
    expect(resetStuck).toHaveBeenCalledTimes(1);
  });

  it('skips resetStuck when runResetStuck is false', async () => {
    dequeueOne.mockResolvedValue(null);
    await runDetailSync(makeMockSupabase(), { runResetStuck: false });
    expect(resetStuck).not.toHaveBeenCalled();
  });

  it('returns action=created after successfully processing an appointment', async () => {
    dequeueOne.mockResolvedValue({
      id: 'queue-1',
      external_id: 'C63QgY32',
      source_url: 'https://agirlandyourdog.com/schedule/a/C63QgY32/1742342400',
      title: 'Buddy',
      type: 'appointment',
      meta: { external_pet_id: '10008' },
      retry_count: 0,
    });
    fetchAppointmentDetails.mockResolvedValue({
      external_id: 'C63QgY32',
      pet_name: 'Buddy',
      pets: [{ id: '10008', name: 'Buddy' }],
      arrival_date: '2026-03-20',
    });
    mapAndSaveAppointment.mockResolvedValue({ stats: { syncCreated: true, syncUpdated: false, dogUpdated: false, boardingUpdated: false }, notices: [] });
    markDone.mockResolvedValue(undefined);
    getQueueDepth.mockResolvedValue(0);

    const result = await runDetailSync(makeMockSupabase());
    expect(result.action).toBe('created');
    expect(result.externalId).toBe('C63QgY32');
    expect(markDone).toHaveBeenCalledWith(expect.anything(), 'queue-1');
  });

  it('returns action=session_cleared and re-queues item on SESSION_EXPIRED during fetch', async () => {
    dequeueOne.mockResolvedValue({
      id: 'queue-2',
      external_id: 'C63QgY99',
      source_url: 'https://agirlandyourdog.com/schedule/a/C63QgY99/111',
      title: 'Max',
      type: 'appointment',
      meta: {},
      retry_count: 0,
    });
    fetchAppointmentDetails.mockRejectedValue(new Error('Session expired — please re-authenticate'));
    clearSiteSession.mockResolvedValue(undefined);

    const supabase = {
      from: () => ({
        select: () => ({ order: () => ({ limit: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        insert: () => Promise.resolve({ error: null }),
      }),
    };

    const result = await runDetailSync(supabase);
    expect(result.action).toBe('session_cleared');
    expect(clearSiteSession).toHaveBeenCalledTimes(1);
  });

  it('returns action=skipped and marks done when applyDetailFilters rejects the appointment', async () => {
    // Regression test: cron path must apply the same post-detail filters as sync.js.
    // A same-day PG daycare appointment (1-hour, no pricing) must be skipped, not saved.
    dequeueOne.mockResolvedValue({
      id: 'queue-pg-daycare',
      external_id: 'C63QgZoi',
      source_url: 'https://agirlandyourdog.com/schedule/a/C63QgZoi/1742860800',
      title: 'PG FT',
      type: 'appointment',
      meta: { external_pet_id: '10008' },
      retry_count: 0,
    });
    fetchAppointmentDetails.mockResolvedValue({
      external_id: 'C63QgZoi',
      pet_name: 'Rover',
      pets: [{ id: '10008', name: 'Rover' }],
      service_type: 'PG FT',
      booking_status: 'confirmed',
      pricing: null,
      check_in_datetime:  '2026-03-24T10:00:00Z',
      check_out_datetime: '2026-03-24T11:00:00Z', // 1 hour — same-day daycare
    });
    markDone.mockResolvedValue(undefined);
    getQueueDepth.mockResolvedValue(0);

    const result = await runDetailSync(makeMockSupabase());
    expect(result.action).toBe('skipped');
    expect(result.reason).toMatch(/same_day/);
    expect(markDone).toHaveBeenCalledWith(expect.anything(), 'queue-pg-daycare', {
      meta: { external_pet_id: '10008', detail_skip: result.reason },
    });
    expect(mapAndSaveAppointment).not.toHaveBeenCalled();
  });

  it('a skipped item with no meta is marked done with only the skip reason (#278)', async () => {
    // Regression test: cron path must apply the same post-detail filters as sync.js.
    // A same-day PG daycare appointment (1-hour, no pricing) must be skipped, not saved.
    dequeueOne.mockResolvedValue({
      id: 'queue-pg-daycare',
      external_id: 'C63QgZoi',
      source_url: 'https://agirlandyourdog.com/schedule/a/C63QgZoi/1742860800',
      title: 'PG FT',
      type: 'appointment',
      meta: null,
      retry_count: 0,
    });
    fetchAppointmentDetails.mockResolvedValue({
      external_id: 'C63QgZoi',
      pet_name: 'Rover',
      pets: [{ id: '10008', name: 'Rover' }],
      service_type: 'PG FT',
      booking_status: 'confirmed',
      pricing: null,
      check_in_datetime:  '2026-03-24T10:00:00Z',
      check_out_datetime: '2026-03-24T11:00:00Z', // 1 hour — same-day daycare
    });
    markDone.mockResolvedValue(undefined);
    getQueueDepth.mockResolvedValue(0);

    const result = await runDetailSync(makeMockSupabase());
    expect(result.action).toBe('skipped');
    expect(result.reason).toMatch(/same_day/);
    expect(markDone).toHaveBeenCalledWith(expect.anything(), 'queue-pg-daycare', {
      meta: { detail_skip: result.reason },
    });
    expect(mapAndSaveAppointment).not.toHaveBeenCalled();
  });
});

// ─── REQ-109 shared runners: one test per acceptance criterion ────────────────
// Expected values come from the REQ-109 "Shared runners" criteria, worked by hand.
// The clock is fixed at local midnight Monday 2026-10-19, so this week's page is
// 10/19 and next week's is 10/26. Only Date is faked; promises run normally.

const SITE = 'https://agirlandyourdog.com';

// A Supabase fake that records what the runners write. sync_settings holds at most one row.
function makeDb({ cursor = null, hasSettingsRow = true, readError = null, writeError = null } = {}) {
  const calls = { settingsSelects: [], settingsOrders: [], settingsUpdates: [], settingsInserts: [], queueUpdates: [] };
  return {
    calls,
    from(table) {
      if (table === 'sync_settings') {
        return {
          select: (cols) => {
            calls.settingsSelects.push(cols);
            return { order: (col, opts) => { calls.settingsOrders.push([col, opts]); return { limit: () => ({ maybeSingle: () => Promise.resolve(
              readError ? { data: null, error: { message: readError } }
                : { data: hasSettingsRow ? { id: 'settings-1', schedule_cursor_date: cursor } : null, error: null },
            ) }) }; } };
          },
          update: (values) => ({ eq: (col, val) => { calls.settingsUpdates.push({ values, col, val }); return Promise.resolve({ error: writeError ? { message: writeError } : null }); } }),
          insert: (values) => { calls.settingsInserts.push(values); return Promise.resolve({ error: writeError ? { message: writeError } : null }); },
        };
      }
      if (table === 'sync_queue') {
        return { update: (values) => ({ eq: (col, val) => { calls.queueUpdates.push({ values, col, val }); return Promise.resolve({ error: null }); } }) };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

// One schedule link in AGYD's markup.
function link({ id, ts = '1792836000', title = '', pet = '', petId = null, href = null }) {
  const petAttr = petId ? ` data-pet="${petId}"` : '';
  return `<a href="${href ?? `/schedule/a/${id}/${ts}`}" class="day-event">`
    + `<span class="day-event-title">${title}</span><span class="event-pet"${petAttr}>${pet}</span></a>`;
}

// One daycare visit: a real-looking week that queues nothing (an empty week fails the scan, #324)
const DAYCARE_ONLY = link({ id: 'DCONLY', title: 'DC:FT' });

// Serve schedule pages by URL; unknown URLs get an empty page. With no pages given, every
// page is daycare-only.
function servePages(pages = {}) {
  const fallback = Object.keys(pages).length > 0 ? '' : DAYCARE_ONLY;
  authenticatedFetch.mockImplementation((url) => Promise.resolve({
    ok: true, status: 200, text: () => Promise.resolve(`<html><body>${pages[url] ?? fallback}</body></html>`),
  }));
}

const fetchedUrls = () => authenticatedFetch.mock.calls.map(([url]) => url);

describe('REQ-109 runScheduleSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 19));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    getSiteSession.mockResolvedValue('session=abc');
    enqueue.mockResolvedValue(undefined);
    getQueueDepth.mockResolvedValue(0);
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [], skipped: 0 });
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 0 });
    servePages();
  });
  afterEach(() => vi.useRealTimers());

  it('fetches this week, next week and the cursor week', async () => {
    const result = await runScheduleSync(makeDb({ cursor: '2026-11-16' }));
    expect(fetchedUrls()).toEqual([
      `${SITE}/schedule/days-7/2026/10/19`,
      `${SITE}/schedule/days-7/2026/10/26`,
      `${SITE}/schedule/days-7/2026/11/16`,
    ]);
    expect(result.pagesScanned).toBe(3);
  });

  it('leaves out the cursor page when the cursor is less than 7 days from this week', async () => {
    await runScheduleSync(makeDb({ cursor: '2026-10-22' }));
    expect(fetchedUrls()).toEqual([`${SITE}/schedule/days-7/2026/10/19`, `${SITE}/schedule/days-7/2026/10/26`]);
  });

  it('leaves out a cursor page less than 7 days before this week', async () => {
    await runScheduleSync(makeDb({ cursor: '2026-10-15' }));
    expect(fetchedUrls()).toEqual([`${SITE}/schedule/days-7/2026/10/19`, `${SITE}/schedule/days-7/2026/10/26`]);
  });

  it('leaves out the cursor page when the cursor is less than 7 days from next week', async () => {
    await runScheduleSync(makeDb({ cursor: '2026-10-30' }));
    expect(fetchedUrls()).toEqual([`${SITE}/schedule/days-7/2026/10/19`, `${SITE}/schedule/days-7/2026/10/26`]);
  });

  it('fetches a cursor page exactly 7 days after next week (not "less than 7")', async () => {
    // 11/2 is 7 days after 10/26 in UTC (CI) and 7 days + 1 h in Pacific (DST ends 11/1): fetched in both.
    await runScheduleSync(makeDb({ cursor: '2026-11-02' }));
    expect(fetchedUrls()[2]).toBe(`${SITE}/schedule/days-7/2026/11/2`);
  });

  it('fetches a cursor page exactly 7 days before this week (not "less than 7")', async () => {
    await runScheduleSync(makeDb({ cursor: '2026-10-12' }));
    expect(fetchedUrls()[2]).toBe(`${SITE}/schedule/days-7/2026/10/12`);
  });

  /** @requirements REQ-108 */
  it('with { reconcile: true } the scan checks the two weeks it read: check-out from Mon 10-19, check-in before Sun 11-01 (#316)', async () => {
    const db = makeDb({ cursor: '2026-11-16' });
    const base = db.from.bind(db);
    const bounds = {};
    db.from = (table) => {
      // No boardings or status changes: the #399 status steps (calendar codes, sweep, started requests,
      // detail changes) find nothing
      if (table === 'boardings' || table === 'booking_status_changes') {
        const b = { select: () => b, eq: () => b, in: () => b, is: () => b, like: () => b, gte: () => b, lt: () => b, lte: () => b,
          then: (resolve) => resolve({ data: [], error: null }) };
        return b;
      }
      if (table !== 'sync_appointments') return base(table);
      const c = { select: () => c, eq: () => c, in: () => c,
        gte: (f, v) => { bounds[f] = v; return c; }, lt: (f, v) => { bounds[f] = v; return c; },
        then: (resolve) => resolve({ data: [], error: null }) };
      return c;
    };
    const result = await runScheduleSync(db, { reconcile: true });
    // Today is Mon 10-19 (week of Sun 10-18): the window is Sun 10-18 to Sun 11-01; a quiet night sends nothing
    expect(bounds).toEqual({ check_out_datetime: '2026-10-19T00:00:00.000Z', check_in_datetime: '2026-11-01T00:00:00.000Z' });
    expect([result.reconcile.mode, result.reconcile.candidates, result.reconcile.alertDelivered]).toEqual(['report_only', 0, null]);
  });

  // A db whose sync_appointments answers `rows` and whose sync_queue has no items, for the reconcile step
  const reconcileDb = (rows, calls = { sync: 0 }) => {
    const db = makeDb({ cursor: '2026-11-16' });
    const base = db.from.bind(db);
    db.from = (table) => {
      if (table === 'sync_queue') return { ...base(table), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      if (table !== 'sync_appointments') return base(table);
      calls.sync++;
      const c = { select: () => c, eq: () => c, in: () => c, gte: () => c, lt: () => c,
        then: (resolve) => resolve({ data: rows, error: null }) };
      return c;
    };
    return db;
  };

  /** @requirements REQ-108 */
  it('a booking listed only on the cursor page is never opened; one on no page is (#316)', async () => {
    servePages({
      [`${SITE}/schedule/days-7/2026/10/19`]: DAYCARE_ONLY,
      [`${SITE}/schedule/days-7/2026/10/26`]: DAYCARE_ONLY,
      [`${SITE}/schedule/days-7/2026/11/16`]: link({ id: 'CURSORONLY', title: '10/27-30' }),
    });
    const rows = [
      { external_id: 'CURSORONLY', source_url: `${SITE}/schedule/a/CURSORONLY/1` },
      { external_id: 'NOWHERE1', source_url: `${SITE}/schedule/a/NOWHERE1/1` },
    ];
    await runScheduleSync(reconcileDb(rows), { reconcile: true });
    const opened = fetchedUrls().filter((u) => u.includes('/schedule/a/'));
    expect(opened).toEqual([`${SITE}/schedule/a/NOWHERE1/1`]);
  });

  /** @requirements REQ-108 */
  it("next week's page empty: nothing is checked, and the run says so (#316)", async () => {
    servePages({
      [`${SITE}/schedule/days-7/2026/10/19`]: DAYCARE_ONLY,
      [`${SITE}/schedule/days-7/2026/11/16`]: DAYCARE_ONLY,
    });
    const calls = { sync: 0 };
    const result = await runScheduleSync(reconcileDb([{ external_id: 'NOWHERE1', source_url: `${SITE}/schedule/a/NOWHERE1/1` }], calls), { reconcile: true });
    expect(result.reconcile.skipped).toBe("Not checked: this week's or next week's page showed no bookings");
    expect(fetchedUrls().filter((u) => u.includes('/schedule/a/'))).toEqual([]);
  });

  /** @requirements REQ-108 */
  it("without { reconcile: true } (the Integration Check's scans) nothing is reconciled: only the pages are fetched (#316)", async () => {
    const result = await runScheduleSync(makeDb({ cursor: '2026-11-16' }));
    expect(result.reconcile).toBeUndefined();
    expect(fetchedUrls()).toHaveLength(3);
  });

  it('with no session, returns session_failed and fetches nothing', async () => {
    getSiteSession.mockRejectedValue(new Error('no credentials'));
    const result = await runScheduleSync(makeDb());
    expect(result.action).toBe('session_failed');
    expect(result.cursorAdvancedTo).toBe('');
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  it('fetches with the session getSiteSession returned, and gives the run its database for the breaker', async () => {
    const db = makeDb({ cursor: '2026-10-19' });
    await runScheduleSync(db);
    expect(setSession).toHaveBeenCalledWith('session=abc', { supabase: db });
  });

  it('REQ-657: while the breaker is tripped, returns site_blocked and fetches nothing', async () => {
    getSiteSession.mockRejectedValue(new SiteAccessError('SITE_BLOCKED', 'blocked'));
    const result = await runScheduleSync(makeDb());
    expect(result.action).toBe('site_blocked');
    expect(result.error).toBeUndefined();
    expect(authenticatedFetch).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a failed cursor read fails the scan before anything is fetched or queued (#275)', async () => {
    const db = makeDb({ readError: 'timeout' });
    await expect(runScheduleSync(db)).rejects.toThrow('sync_settings read failed: timeout');
    expect(authenticatedFetch).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.calls.settingsInserts).toEqual([]);
  });

  it('a failed cursor write fails the scan (#275)', async () => {
    await expect(runScheduleSync(makeDb({ cursor: '2026-10-19', writeError: 'disk full' })))
      .rejects.toThrow('sync_settings cursor write failed: disk full');
  });

  it('every sync_settings read takes the lowest id, so a duplicate row can\'t split the cursor (#275)', async () => {
    const db = makeDb({ cursor: '2026-10-19' });
    await runScheduleSync(db);
    expect(db.calls.settingsOrders.length).toBeGreaterThan(0);
    expect(db.calls.settingsOrders.every(([col, opts]) => col === 'id' && opts.ascending === true)).toBe(true);
  });

  it('a failed enqueue makes the scan enqueue_failed, naming the ID, and the cursor still moves (#275)', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'GOOD', title: '10/24-27' }) + link({ id: 'BAD', title: '10/25-28' }) });
    enqueue.mockImplementation(async (_db, item) => { if (item.external_id === 'BAD') throw new Error('insert failed'); return 'queued'; });
    const db = makeDb({ cursor: '2026-10-19' });
    const result = await runScheduleSync(db);
    expect(result.action).toBe('enqueue_failed');
    expect(result.failedEnqueues).toBe(1);
    expect(result.failedEnqueueIds).toEqual(['BAD']);
    expect(result.queued).toBe(1);
    expect(result.cursorAdvancedTo).toBe('2026-10-26');
    expect(db.calls.settingsUpdates.map((u) => u.values.schedule_cursor_date)).toEqual(['2026-10-26']);
  });

  it('enqueue_failed names at most the first 5 failed IDs but counts them all', async () => {
    const ids = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7'];
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: ids.map((id) => link({ id, title: '10/24-27' })).join('') });
    enqueue.mockRejectedValue(new Error('down'));
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.failedEnqueues).toBe(7);
    expect(result.failedEnqueueIds).toEqual(['F1', 'F2', 'F3', 'F4', 'F5']);
  });

  it('a scan with no failed enqueue is ok and carries no failure fields', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'GOOD', title: '10/24-27' }) });
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.action).toBe('ok');
    expect('failedEnqueues' in result).toBe(false);
  });

  it('a login page clears the session, enqueues nothing and leaves the cursor', async () => {
    authenticatedFetch.mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve('<form>login password</form>') });
    const db = makeDb({ cursor: '2026-11-16' });
    const result = await runScheduleSync(db);
    expect(result.action).toBe('session_cleared');
    expect(result.reason).toBe('session_expired');
    expect(result.cursorAdvancedTo).toBe('');
    expect(clearSiteSession).toHaveBeenCalledWith(db);
    expect(enqueue).not.toHaveBeenCalled();
    expect(db.calls.settingsUpdates).toEqual([]);
  });

  it('a page with "login" but no "password" is a schedule, not a login form', async () => {
    authenticatedFetch.mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve(`<a href="/login">log out</a>${DAYCARE_ONLY}`) });
    const result = await runScheduleSync(makeDb());
    expect(result.action).toBe('ok');
  });

  it('a page with "password" but no "login" is a schedule, not a login form', async () => {
    authenticatedFetch.mockResolvedValue({ ok: true, status: 200, text: () => Promise.resolve(`<p>reset password</p>${DAYCARE_ONLY}`) });
    const result = await runScheduleSync(makeDb());
    expect(result.action).toBe('ok');
  });

  it('a non-OK HTTP status throws so the cron records a failure', async () => {
    authenticatedFetch.mockResolvedValue({ ok: false, status: 503, text: () => Promise.resolve('') });
    await expect(runScheduleSync(makeDb())).rejects.toThrow('Schedule fetch failed: 503');
  });

  it('an appointment on two pages is counted and queued once', async () => {
    const both = link({ id: 'APPT1', title: '10/24-27' });
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: both, [`${SITE}/schedule/days-7/2026/10/26`]: both });
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.found).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('a non-boarding title is skipped and counted; a boarding title is queued', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'DAYCARE', title: 'DC FT' }) + link({ id: 'STAY', title: '10/24-27' }) });
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.skipped).toBe(1);
    expect(result.queued).toBe(1);
    expect(enqueue.mock.calls.map(([, item]) => item.external_id)).toEqual(['STAY']);
  });

  it('counts the scan\'s re-queued edits and ignored URL changes from what enqueue did (#278)', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]:
      link({ id: 'EDITED', title: '10/24-28' }) + link({ id: 'SERIES', title: 'PG:FT' })
      + link({ id: 'SERIES2', title: 'P/G FT' }) + link({ id: 'SAME', title: '10/20-22' }) });
    const outcomes = { EDITED: 'requeued_edited', SERIES: 'url_change_ignored', SERIES2: 'url_change_ignored', SAME: 'unchanged' };
    enqueue.mockImplementation(async (_db, item) => outcomes[item.external_id]);
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.requeuedEdited).toBe(1);
    expect(result.urlChangesIgnored).toBe(2);
    expect(result.queued).toBe(4);
  });

  it('a non-boarding title with leading spaces is still skipped', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'DAYCARE', title: '  DC FT' }) });
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.skipped).toBe(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("enqueues the ID, absolute URL, title and the schedule's pet IDs (a cross-check only, #344)", async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'STAY', ts: '1792836000', title: '10/24-27', pet: 'Dog A', petId: '10001' }) });
    const db = makeDb({ cursor: '2026-10-19' });
    await runScheduleSync(db);
    expect(enqueue).toHaveBeenCalledWith(db, {
      external_id: 'STAY',
      source_url: `${SITE}/schedule/a/STAY/1792836000`,
      title: '10/24-27',
      meta: { schedule_pet_ids: ['10001'] },
    });
  });

  it('an untitled appointment is queued under its pet name, with no meta when it has no pet ID', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'STAY', pet: 'Dog A' }) });
    await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    const [, item] = enqueue.mock.calls[0];
    expect(item.title).toBe('Dog A');
    expect(item.meta).toEqual({});
  });

  it('an appointment with no title and no pet name is queued with an empty title', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'STAY' }) });
    await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(enqueue.mock.calls[0][1].title).toBe('');
  });

  it('one failed enqueue does not stop the others, and only successes count as queued', async () => {
    servePages({ [`${SITE}/schedule/days-7/2026/10/19`]: link({ id: 'A', title: '10/24-27' }) + link({ id: 'B', title: '10/25-28' }) });
    enqueue.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(undefined);
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(result.found).toBe(2);
    expect(result.queued).toBe(1);
  });

  // Pages on Mon 10-19: this week (10-18 to 10-24), next week (10-25 to 10-31), cursor week (11-15 to 11-21)
  const dc = (id, day) => ({ external_id: id, appointment_date: day, service_category: 'DC' });

  /** @requirements REQ-613 */
  it('REQ-613: saves each page on its own, with the days of its week that show a DC/PG visit', async () => {
    const thisWeek = [dc('d1', '2026-10-19'), dc('d2', '2026-10-16'), { ...dc('b1', '2026-10-20'), service_category: 'Boarding' }];
    const nextWeek = [dc('d3', '2026-10-27')];
    const cursorWeek = [dc('d4', '2026-11-16'), dc('d5', '2026-11-18')];
    parseDaytimeSchedulePageDetailed
      .mockReturnValueOnce({ rows: thisWeek, skipped: 0 })
      .mockReturnValueOnce({ rows: nextWeek, skipped: 0 })
      .mockReturnValueOnce({ rows: cursorWeek, skipped: 0 });
    saveDaytimePage
      .mockResolvedValueOnce({ upserted: 3, marked: 2, held: [], errors: 0 })
      .mockResolvedValueOnce({ upserted: 1, marked: 0, held: ['2026-10-27'], errors: 0 })
      .mockResolvedValueOnce({ upserted: 0, marked: 0, held: [], errors: 1 });
    const db = makeDb({ cursor: '2026-11-16' });
    const result = await runScheduleSync(db);

    expect(saveDaytimePage).toHaveBeenCalledTimes(3);
    const pages = saveDaytimePage.mock.calls.map(([d, page]) => ({ db: d === db, rows: page.rows, judged: page.judged }));
    expect(pages).toEqual([
      // 10-16 is before the page's week (an open visit) and the Boarding row isn't judged
      { db: true, rows: thisWeek, judged: ['2026-10-19'] },
      { db: true, rows: nextWeek, judged: ['2026-10-27'] },
      { db: true, rows: cursorWeek, judged: ['2026-11-16', '2026-11-18'] },
    ]);
    expect(saveDaytimePage.mock.calls.every(([, page]) => !Number.isNaN(Date.parse(page.fetchedAt)))).toBe(true);
    expect(result.daytimeUpserted).toBe(4);
    expect(result.daytimeGone).toBe(2);
    expect(result.daytimeHeld).toEqual(['2026-10-27']);
    expect(result.daytimeErrors).toBe(1);
    expect(result.daytimeUnjudged).toBe(0);
  });

  /** @requirements REQ-613 */
  it('REQ-613: a page with a visit the parser skipped judges no day, and is counted', async () => {
    parseDaytimeSchedulePageDetailed.mockReturnValueOnce({ rows: [dc('d1', '2026-10-19')], skipped: 1 });
    const result = await runScheduleSync(makeDb({ cursor: '2026-11-16' }));
    expect(saveDaytimePage.mock.calls[0][1].judged).toEqual([]);
    expect(result.daytimeUnjudged).toBe(1);
  });

  /** @requirements REQ-613 */
  it('REQ-613: a page redirected to another week judges no day; one moved within its week still does', async () => {
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [dc('d1', '2026-10-19'), dc('d3', '2026-10-27')], skipped: 0 });
    authenticatedFetch.mockImplementation((url) => Promise.resolve({
      ok: true, status: 200, text: () => Promise.resolve(`<html><body>${DAYCARE_ONLY}</body></html>`),
      redirected: true,
      url: url.endsWith('/2026/10/19') ? `${SITE}/schedule/days-7/2026/10/18` : `${SITE}/schedule/days-7/2026/12/6`,
    }));
    const result = await runScheduleSync(makeDb({ cursor: '2026-11-16' }));
    expect(saveDaytimePage.mock.calls.map(([, page]) => page.judged)).toEqual([['2026-10-19'], [], []]);
    expect(result.daytimeUnjudged).toBe(2);
  });

  it('saves the cursor + 7 days on the existing settings row', async () => {
    const db = makeDb({ cursor: '2026-11-16' });
    const result = await runScheduleSync(db);
    expect(db.calls.settingsUpdates).toEqual([{ values: { schedule_cursor_date: '2026-11-23' }, col: 'id', val: 'settings-1' }]);
    expect(db.calls.settingsInserts).toEqual([]);
    expect(result.cursorAdvancedTo).toBe('2026-11-23');
  });

  it('reports cursorAdvancedTo as the saved local date, even late in the evening', async () => {
    vi.setSystemTime(new Date(2026, 9, 19, 23, 30));
    const db = makeDb({ cursor: '2026-11-16' });
    const result = await runScheduleSync(db);
    expect(result.cursorAdvancedTo).toBe(db.calls.settingsUpdates[0].values.schedule_cursor_date);
  });

  it('with no settings row, starts the cursor at today and inserts today + 7 days', async () => {
    const db = makeDb({ hasSettingsRow: false });
    await runScheduleSync(db);
    expect(db.calls.settingsInserts).toEqual([{ schedule_cursor_date: '2026-10-26' }]);
    expect(db.calls.settingsUpdates).toEqual([]);
  });

  it('a cursor date is zero-padded to YYYY-MM-DD', async () => {
    const db = makeDb({ cursor: '2026-09-01' });
    await runScheduleSync(db);
    expect(db.calls.settingsUpdates[0].values.schedule_cursor_date).toBe('2026-09-08');
  });

  it('a cursor landing exactly on today + 56 days is kept, not wrapped', async () => {
    const db = makeDb({ cursor: '2026-12-07' });
    await runScheduleSync(db);
    expect(db.calls.settingsUpdates[0].values.schedule_cursor_date).toBe('2026-12-14');
  });

  it('a cursor past today + 56 days wraps back to today', async () => {
    const db = makeDb({ cursor: '2026-12-08' });
    await runScheduleSync(db);
    expect(db.calls.settingsUpdates[0].values.schedule_cursor_date).toBe('2026-10-19');
  });

  it('reads the cursor column and the row id from sync_settings', async () => {
    const db = makeDb({ cursor: '2026-10-19' });
    await runScheduleSync(db);
    expect(db.calls.settingsSelects).toEqual(['schedule_cursor_date', 'id']);
  });

  it('returns ok with the pending queue depth', async () => {
    getQueueDepth.mockResolvedValue(7);
    const result = await runScheduleSync(makeDb({ cursor: '2026-10-19' }));
    expect(result.action).toBe('ok');
    expect(result.queueDepth).toBe(7);
  });
});

describe('REQ-109 parseScheduleHtml', () => {
  it('makes a relative appointment link absolute', () => {
    const [appt] = parseScheduleHtml(link({ id: 'X', ts: '123' }));
    expect(appt.url).toBe(`${SITE}/schedule/a/X/123`);
    expect(appt.timestamp).toBe('123');
  });

  it('keeps an absolute appointment link as it is', () => {
    const [appt] = parseScheduleHtml(link({ id: 'X', href: 'https://other.example.com/schedule/a/X/123' }));
    expect(appt.url).toBe('https://other.example.com/schedule/a/X/123');
  });

  it('reads a link whose href comes after other attributes', () => {
    const [appt] = parseScheduleHtml('<a class="day-event" data-x="1" href="/schedule/a/X/123">x</a>');
    expect(appt.id).toBe('X');
  });

  it('ignores a link without a numeric timestamp', () => {
    expect(parseScheduleHtml(link({ id: 'X', href: '/schedule/a/X/edit' }))).toEqual([]);
  });

  it('reads each field from its own class, trimmed', () => {
    const html = '<a href="/schedule/a/X/1"><span class="other">noise</span><span class="event-client"> Pat Example </span>'
      + '<span class="day-event-title"> 10/24-27 </span><span class="day-event-time"> 9:00 AM </span></a>';
    const [appt] = parseScheduleHtml(html);
    expect(appt.time).toBe('9:00 AM');
    expect(appt.title).toBe('10/24-27');
    expect(appt.clientName).toBe('Pat Example');
  });

  it('a field missing from the link is an empty string', () => {
    const [appt] = parseScheduleHtml('<a href="/schedule/a/X/1"><span class="event-pet">Dog A</span></a>');
    expect(appt.time).toBe('');
    expect(appt.title).toBe('');
  });

  it('collects every data-pet ID in a link', () => {
    const html = '<a href="/schedule/a/X/1"><span data-pet="10001"></span><span data-pet="10002"></span></a>';
    expect(parseScheduleHtml(html)[0].petIds).toEqual(['10001', '10002']);
  });
});

describe('REQ-109 runDetailSync', () => {
  const appointmentItem = (over = {}) => ({
    id: 'q1', external_id: 'C63X', type: 'appointment', title: 'Dog A 10/24-27', retry_count: 0,
    source_url: `${SITE}/schedule/a/C63X/1792836000`, meta: { external_pet_id: '10001' }, ...over,
  });
  const formItem = (over = {}) => ({
    id: 'q1', external_id: 'form-b1', type: 'form', title: 'Dog A', retry_count: 0,
    source_url: `${SITE}/pets/10001/forms`, meta: { boarding_id: 'b1', external_pet_id: '10001' }, ...over,
  });
  const saved = (stats, notices = []) => mapAndSaveAppointment.mockResolvedValue({
    stats: { syncCreated: false, syncUpdated: false, dogUpdated: false, boardingUpdated: false, ...stats },
    notices,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    getSiteSession.mockResolvedValue('session=abc');
    resetStuck.mockResolvedValue(0);
    getQueueDepth.mockResolvedValue(4);
    fetchAppointmentDetails.mockResolvedValue({ external_id: 'C63X', pet_name: 'Dog A', pets: [{ id: '10001', name: 'Dog A' }] });
    saved({});
  });

  it('with no session, returns session_failed before dequeuing anything', async () => {
    getSiteSession.mockRejectedValue(new Error('no credentials'));
    const result = await runDetailSync(makeDb());
    expect(result.action).toBe('session_failed');
    expect(dequeueOne).not.toHaveBeenCalled();
  });

  it('processes the item with the session getSiteSession returned, and gives the run its database for the breaker', async () => {
    dequeueOne.mockResolvedValue(null);
    const db = makeDb();
    await runDetailSync(db);
    expect(setSession).toHaveBeenCalledWith('session=abc', { supabase: db });
  });

  it('REQ-657: while the breaker is tripped, returns site_blocked before dequeuing anything', async () => {
    getSiteSession.mockRejectedValue(new SiteAccessError('SITE_BLOCKED', 'blocked'));
    const result = await runDetailSync(makeDb());
    expect(result).toEqual({ action: 'site_blocked' });
    expect(dequeueOne).not.toHaveBeenCalled();
    expect(fetchAppointmentDetails).not.toHaveBeenCalled();
  });

  it('a form item with no pet ID is marked done and skipped as no_pet_id', async () => {
    dequeueOne.mockResolvedValue(formItem({ meta: { boarding_id: 'b1' } }));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result).toEqual({ action: 'skipped', reason: 'no_pet_id', externalId: 'form-b1', queueDepth: 4 });
    expect(markDone).toHaveBeenCalledWith(db, 'q1');
    expect(fetchAndStoreBoardingForm).not.toHaveBeenCalled();
  });

  it('a form item is fetched and stored for its boarding and pet, then marked done', async () => {
    dequeueOne.mockResolvedValue(formItem());
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(fetchAndStoreBoardingForm).toHaveBeenCalledWith(db, 'b1', '10001', 'Dog A');
    expect(markDone).toHaveBeenCalledWith(db, 'q1');
    expect(result).toEqual({ action: 'form_stored', externalId: 'form-b1', queueDepth: 4 });
  });

  it("a form item for another pet than its boarding's dog is not fetched: done, marked, and Kate is told (#344)", async () => {
    dequeueOne.mockResolvedValue(formItem());
    formJobPetMatches.mockResolvedValueOnce(false);
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(formJobPetMatches).toHaveBeenCalledWith(db, 'b1', '10001');
    expect(fetchAndStoreBoardingForm).not.toHaveBeenCalled();
    expect(markDone).toHaveBeenCalledWith(db, 'q1', { meta: { boarding_id: 'b1', external_pet_id: '10001', form_skip: 'pet_id_mismatch' } });
    expect(result).toEqual({
      action: 'skipped', reason: 'pet_id_mismatch', externalId: 'form-b1', queueDepth: 4,
      notice: "form-b1: its form job is for pet 10001, not its boarding's dog's pet ID, so no form was fetched",
    });
  });

  it('a database error during the pet check marks the form item failed, like a fetch error', async () => {
    dequeueOne.mockResolvedValue(formItem());
    formJobPetMatches.mockRejectedValueOnce(new Error('db down'));
    const result = await runDetailSync(makeDb());
    expect(result.action).toBe('form_failed');
    expect(fetchAndStoreBoardingForm).not.toHaveBeenCalled();
  });

  it('an untitled form item is fetched with an empty title', async () => {
    dequeueOne.mockResolvedValue(formItem({ title: null }));
    const db = makeDb();
    await runDetailSync(db);
    expect(fetchAndStoreBoardingForm).toHaveBeenCalledWith(db, 'b1', '10001', '');
  });

  it('an expired session during a form fetch clears the session and puts the item back to pending', async () => {
    dequeueOne.mockResolvedValue(formItem());
    fetchAndStoreBoardingForm.mockRejectedValue(new Error('Session expired'));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result).toEqual({ action: 'session_cleared', reason: 'session_expired' });
    expect(clearSiteSession).toHaveBeenCalledWith(db);
    expect(db.calls.queueUpdates).toEqual([{ values: { status: 'pending', processing_started_at: null }, col: 'id', val: 'q1' }]);
    expect(markFailed).not.toHaveBeenCalled();
  });

  /** @requirements REQ-657 */
  it('a 429/403 during a form fetch puts the item back without a retry and stops the run (#324)', async () => {
    dequeueOne.mockResolvedValue(formItem());
    const throttled = new SiteThrottled(429);
    fetchAndStoreBoardingForm.mockRejectedValue(throttled);
    const db = makeDb();
    await expect(runDetailSync(db)).rejects.toBe(throttled);
    expect(db.calls.queueUpdates).toEqual([{ values: { status: 'pending', processing_started_at: null }, col: 'id', val: 'q1' }]);
    expect(markFailed).not.toHaveBeenCalled();
  });

  it('any other form error marks the item failed', async () => {
    dequeueOne.mockResolvedValue(formItem());
    fetchAndStoreBoardingForm.mockRejectedValue(new Error('form page 500'));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(markFailed).toHaveBeenCalledWith(db, 'q1', 'form page 500');
    expect(result).toEqual({ action: 'form_failed', error: 'form page 500', externalId: 'form-b1', queueDepth: 4 });
    expect(markDone).not.toHaveBeenCalled();
  });

  it('a form error is recorded with its first 200 characters', async () => {
    dequeueOne.mockResolvedValue(formItem());
    fetchAndStoreBoardingForm.mockRejectedValue(new Error('f'.repeat(250)));
    const db = makeDb();
    await runDetailSync(db);
    expect(markFailed).toHaveBeenCalledWith(db, 'q1', 'f'.repeat(200));
  });

  it("an item with no type is an appointment, fetched by the ID and timestamp in its URL", async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ type: undefined }));
    await runDetailSync(makeDb());
    expect(fetchAppointmentDetails).toHaveBeenCalledWith('C63X', '1792836000');
    expect(fetchAndStoreBoardingForm).not.toHaveBeenCalled();
  });

  it("an appointment whose URL doesn't match is fetched by its external_id with no timestamp", async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ source_url: `${SITE}/somewhere/else` }));
    await runDetailSync(makeDb());
    expect(fetchAppointmentDetails).toHaveBeenCalledWith('C63X', '');
  });

  it("a page with no pet element (a staff member's dog) is named from the title before its first date", async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    fetchAppointmentDetails.mockResolvedValue({ external_id: 'C63X', pet_name: null, pets: [] });
    await runDetailSync(makeDb());
    expect(mapAndSaveAppointment.mock.calls[0][0].pet_name).toBe('Dog A');
  });

  it("a page with pets keeps its own first pet's name, not the title", async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    fetchAppointmentDetails.mockResolvedValue({ external_id: 'C63X', pet_name: 'Dog B', pets: [{ id: '10002', name: 'Dog B' }] });
    await runDetailSync(makeDb());
    expect(mapAndSaveAppointment.mock.calls[0][0].pet_name).toBe('Dog B');
  });

  it("is saved with only the schedule's pet IDs as a cross-check, never a stored external_pet_id (#344), and marked done", async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: { external_pet_id: '99999', schedule_pet_ids: ['10001'] } }));
    const db = makeDb();
    await runDetailSync(db);
    expect(mapAndSaveAppointment.mock.calls[0][1]).toEqual({ supabase: db, schedulePetIds: ['10001'] });
    expect(markDone).toHaveBeenCalledWith(db, 'q1');
  });

  it('an item with no meta is saved with no schedule pet IDs', async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: undefined }));
    await runDetailSync(makeDb());
    expect(mapAndSaveAppointment.mock.calls[0][1].schedulePetIds).toEqual([]);
  });

  it("what couldn't be saved is the run's notice, with the booking and its title, and is kept on the item (#344)", async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: { schedule_pet_ids: ['10001'] } }));
    saved({}, ['first', 'second']);
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result.notice).toBe('C63X "Dog A 10/24-27": first; second');
    expect(markDone).toHaveBeenCalledWith(db, 'q1', { meta: { schedule_pet_ids: ['10001'], detail_notice: 'C63X "Dog A 10/24-27": first; second' } });
  });

  it('a notice for an item with no title or meta still names the booking', async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ title: null, meta: undefined }));
    saved({}, ['first']);
    const result = await runDetailSync(makeDb());
    expect(result.notice).toBe('C63X "": first');
  });

  it('the same notice on the next read of the booking is not repeated', async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: { detail_notice: 'C63X "Dog A 10/24-27": first' } }));
    saved({}, ['first']);
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result.notice).toBeNull();
    expect(markDone).toHaveBeenCalledWith(db, 'q1');
  });

  it('a notice that changed is reported again', async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: { detail_notice: 'C63X "Dog A 10/24-27": first' } }));
    saved({}, ['other']);
    const result = await runDetailSync(makeDb());
    expect(result.notice).toBe('C63X "Dog A 10/24-27": other');
  });

  it('a read with nothing to report drops the stored notice, so a later one is reported', async () => {
    dequeueOne.mockResolvedValue(appointmentItem({ meta: { schedule_pet_ids: ['10001'], detail_notice: 'C63X "Dog A 10/24-27": first' } }));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result.notice).toBeNull();
    expect(markDone).toHaveBeenCalledWith(db, 'q1', { meta: { schedule_pet_ids: ['10001'] } });
  });

  it('a new sync record is created', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    saved({ syncCreated: true });
    expect(await runDetailSync(makeDb())).toEqual({ action: 'created', externalId: 'C63X', queueDepth: 4, notice: null });
  });

  it.each(['syncUpdated', 'dogUpdated', 'boardingUpdated'])('a %s change is updated', async (flag) => {
    dequeueOne.mockResolvedValue(appointmentItem());
    saved({ [flag]: true });
    expect((await runDetailSync(makeDb())).action).toBe('updated');
  });

  it('no change is unchanged', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    expect((await runDetailSync(makeDb())).action).toBe('unchanged');
  });

  it('an expired session during a detail fetch puts the item back to pending, not failed', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    fetchAppointmentDetails.mockRejectedValue(new Error('Session expired — please re-authenticate'));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result).toEqual({ action: 'session_cleared', reason: 'session_expired' });
    expect(db.calls.queueUpdates).toEqual([{ values: { status: 'pending', processing_started_at: null }, col: 'id', val: 'q1' }]);
    expect(markFailed).not.toHaveBeenCalled();
  });

  /** @requirements REQ-657 */
  it('a 429/403 during a detail fetch puts the item back without a retry and stops the run (#324)', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    const throttled = new SiteThrottled(403);
    fetchAppointmentDetails.mockRejectedValue(throttled);
    const db = makeDb();
    await expect(runDetailSync(db)).rejects.toBe(throttled);
    expect(db.calls.queueUpdates).toEqual([{ values: { status: 'pending', processing_started_at: null }, col: 'id', val: 'q1' }]);
    expect(markFailed).not.toHaveBeenCalled();
    expect(mapAndSaveAppointment).not.toHaveBeenCalled();
  });

  it('any other detail fetch error marks the item failed with the first 200 characters', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    fetchAppointmentDetails.mockRejectedValue(new Error('x'.repeat(250)));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(markFailed).toHaveBeenCalledWith(db, 'q1', 'x'.repeat(200));
    expect(result).toEqual({ action: 'failed', error: 'x'.repeat(200), externalId: 'C63X', queueDepth: 4 });
    expect(mapAndSaveAppointment).not.toHaveBeenCalled();
  });

  it('a save error marks the item failed, not done', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    mapAndSaveAppointment.mockRejectedValue(new Error('upsert conflict'));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(markFailed).toHaveBeenCalledWith(db, 'q1', 'upsert conflict');
    expect(markDone).not.toHaveBeenCalled();
    expect(result).toEqual({ action: 'save_failed', error: 'upsert conflict', externalId: 'C63X', queueDepth: 4 });
  });

  it.each([
    ['form fetch', () => { dequeueOne.mockResolvedValue(formItem()); fetchAndStoreBoardingForm.mockRejectedValue('form page timeout'); }, 'form_failed'],
    ['detail fetch', () => { dequeueOne.mockResolvedValue(appointmentItem()); fetchAppointmentDetails.mockRejectedValue('detail timeout'); }, 'failed'],
    ['save', () => { dequeueOne.mockResolvedValue(appointmentItem()); mapAndSaveAppointment.mockRejectedValue({ code: '23505' }); }, 'save_failed'],
    ['form fetch, rejected with nothing', () => { dequeueOne.mockResolvedValue(formItem()); fetchAndStoreBoardingForm.mockRejectedValue(undefined); }, 'form_failed'],
    ['detail fetch, rejected with nothing', () => { dequeueOne.mockResolvedValue(appointmentItem()); fetchAppointmentDetails.mockRejectedValue(undefined); }, 'failed'],
  ])('a thrown non-Error during the %s still marks the item failed', async (_step, arrange, action) => {
    arrange();
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(result.action).toBe(action);
    expect(markFailed).toHaveBeenCalledTimes(1);
    expect(markFailed.mock.calls[0][1]).toBe('q1');
  });

  it('a save error is recorded with its first 200 characters', async () => {
    dequeueOne.mockResolvedValue(appointmentItem());
    mapAndSaveAppointment.mockRejectedValue(new Error('s'.repeat(250)));
    const db = makeDb();
    const result = await runDetailSync(db);
    expect(markFailed).toHaveBeenCalledWith(db, 'q1', 's'.repeat(200));
    expect(result.error).toBe('s'.repeat(200));
  });
});
