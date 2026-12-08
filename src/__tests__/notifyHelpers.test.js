/**
 * Tests for refreshDaytimeSchedule — all 7 exit paths.
 * @requirements REQ-v5.0-M1-2, REQ-657
 *
 * The function's contract: NEVER throws. Every exit path returns
 * { refreshed: boolean, rowCount: number, warning: string|null }.
 *
 * Exit paths:
 *   0. breaker tripped (#324)          → { refreshed: false, warning: null }, no request
 *   1. getSiteSession throws            → { refreshed: false, warning: 'Session unavailable: ...' }
 *   2. authenticatedFetch throws SESSION_EXPIRED → clears session → { refreshed: false, warning: '...' }
 *   3. authenticatedFetch throws (other) → { refreshed: false, warning: 'Schedule fetch failed: ...' }
 *   4. rows.length === 0 + large HTML   → { refreshed: true, rowCount: 0, warning: '...access-denied...' }
 *   5. rows.length === 0 + small HTML   → { refreshed: true, rowCount: 0, warning: '...small/empty...' }
 *   6. Normal success (upsert errors)   → { refreshed: true, rowCount: N, warning: null }
 *   7. Unexpected error (outer catch)   → { refreshed: false, warning: 'Unexpected refresh error: ...' }
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { refreshDaytimeSchedule } from '../lib/notifyHelpers.js';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock('../lib/scraper/siteAccess.js', async (importOriginal) => ({
  SiteAccessError: (await importOriginal()).SiteAccessError,
  getSiteSession: vi.fn(),
  clearSiteSession: vi.fn(),
}));

vi.mock('../lib/scraper/auth.js', async (importOriginal) => ({
  SiteThrottled: (await importOriginal()).SiteThrottled,
  setSession: vi.fn(),
  authenticatedFetch: vi.fn(),
}));

// The parse and the database save are faked; which days a page judges and the redirect rule are real
vi.mock('../lib/scraper/daytimeSchedule.js', async (importOriginal) => ({
  ...(await importOriginal()),
  parseDaytimeSchedulePageDetailed: vi.fn(),
  saveDaytimePage: vi.fn(),
}));

import { getSiteSession, clearSiteSession, SiteAccessError } from '../lib/scraper/siteAccess.js';
import { setSession, authenticatedFetch } from '../lib/scraper/auth.js';
import { parseDaytimeSchedulePageDetailed, saveDaytimePage } from '../lib/scraper/daytimeSchedule.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MOCK_SUPABASE = {}; // refreshDaytimeSchedule passes it through; mocks handle it
const TEST_DATE = new Date(2026, 2, 20); // March 20 2026 (local)

const SMALL_HTML = '<html>tiny</html>';
const LARGE_HTML = 'x'.repeat(11000); // > 10000 bytes → access-denied heuristic

function makeHtmlResponse(body, status = 200, extra = {}) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body), ...extra };
}

// The page for Fri 3-20 shows Sun 3-15 to Sat 3-21
const DC_ON_20TH = { external_id: 'A1', appointment_date: '2026-03-20', service_category: 'DC' };
const PG_ON_21ST = { external_id: 'B1', appointment_date: '2026-03-21', service_category: 'PG' };

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  // Default: happy path
  getSiteSession.mockResolvedValue('session-cookies');
  setSession.mockReturnValue(undefined);
  authenticatedFetch.mockResolvedValue(makeHtmlResponse('<valid html>'));
  parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [DC_ON_20TH, PG_ON_21ST], skipped: 0 });
  saveDaytimePage.mockResolvedValue({ upserted: 2, marked: 0, held: [], errors: 0 });
});

// ---------------------------------------------------------------------------
// Exit path 0: the breaker is tripped (#324)
// ---------------------------------------------------------------------------

describe('REQ-657 exit path 0: the breaker is tripped', () => {
  it('makes no request and returns no warning (the breaker already alerted)', async () => {
    getSiteSession.mockRejectedValue(new SiteAccessError('SITE_BLOCKED', 'blocked'));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result).toEqual({ refreshed: false, rowCount: 0, warning: null });
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  it('gives the run its database, so a 429 during the refresh trips the breaker', async () => {
    await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(setSession).toHaveBeenCalledWith('session-cookies', { supabase: MOCK_SUPABASE });
  });
});

// ---------------------------------------------------------------------------
// Exit path 1: getSiteSession throws
// ---------------------------------------------------------------------------

describe('exit path 1: getSiteSession throws', () => {
  it('returns { refreshed: false } with session warning', async () => {
    getSiteSession.mockRejectedValue(new Error('No credentials'));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/Session unavailable/);
    expect(result.warning).toMatch(/No credentials/);
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Exit path 2: authenticatedFetch throws SESSION_EXPIRED
// ---------------------------------------------------------------------------

describe('exit path 2: SESSION_EXPIRED', () => {
  it('clears session and returns { refreshed: false } with expiry warning', async () => {
    authenticatedFetch.mockRejectedValue(new Error('SESSION_EXPIRED'));
    clearSiteSession.mockResolvedValue(undefined);

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/Session expired/);
    expect(clearSiteSession).toHaveBeenCalledWith(MOCK_SUPABASE);
    expect(parseDaytimeSchedulePageDetailed).not.toHaveBeenCalled();
  });

  it('returns { refreshed: false } even if clearSiteSession also fails', async () => {
    authenticatedFetch.mockRejectedValue(new Error('SESSION_EXPIRED'));
    clearSiteSession.mockRejectedValue(new Error('DB unavailable'));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.warning).toMatch(/Session expired/);
  });
});

// ---------------------------------------------------------------------------
// Exit path 3: authenticatedFetch throws (non-SESSION_EXPIRED)
// ---------------------------------------------------------------------------

describe('exit path 3: authenticatedFetch throws (other)', () => {
  it('returns { refreshed: false } with fetch error warning', async () => {
    authenticatedFetch.mockRejectedValue(new Error('ECONNREFUSED'));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/Schedule fetch failed/);
    expect(result.warning).toMatch(/ECONNREFUSED/);
    expect(clearSiteSession).not.toHaveBeenCalled();
  });

  /** @requirements REQ-657 */
  it('an error status is a failed fetch, not a schedule with 0 events (#324)', async () => {
    authenticatedFetch.mockResolvedValue(makeHtmlResponse('<html>Service Unavailable</html>', 503));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.warning).toBe('Schedule fetch failed: HTTP 503');
  });

  /** @requirements REQ-657 */
  it('a 429 leaves the roster on its data with no warning: the breaker sent the one alert (#324)', async () => {
    const { SiteThrottled } = await vi.importActual('../lib/scraper/auth.js');
    authenticatedFetch.mockRejectedValue(new SiteThrottled(429));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result).toEqual({ refreshed: false, rowCount: 0, warning: null });
  });
});

// ---------------------------------------------------------------------------
// Exit path 4: 0 rows parsed + large HTML (access-denied heuristic)
// ---------------------------------------------------------------------------

describe('exit path 4: 0 rows + large HTML', () => {
  it('returns { refreshed: true, rowCount: 0 } with access-denied warning', async () => {
    authenticatedFetch.mockResolvedValue(makeHtmlResponse(LARGE_HTML));
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [], skipped: 0 });
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 0 });

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(true);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/access-denied/);
    expect(result.warning).toMatch(/0 daytime events/);
  });
});

// ---------------------------------------------------------------------------
// Exit path 5: 0 rows parsed + small HTML
// ---------------------------------------------------------------------------

describe('exit path 5: 0 rows + small HTML', () => {
  it('returns { refreshed: true, rowCount: 0 } with small/empty warning', async () => {
    authenticatedFetch.mockResolvedValue(makeHtmlResponse(SMALL_HTML));
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [], skipped: 0 });
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 0 });

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(true);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/small\/empty/);
  });
});

// ---------------------------------------------------------------------------
// Exit path 6: normal success (upsert may have errors, warning is null)
// ---------------------------------------------------------------------------

describe('exit path 6: normal success', () => {
  it('returns { refreshed: true, rowCount: N, warning: null } on a clean save', async () => {
    saveDaytimePage.mockResolvedValue({ upserted: 5, marked: 1, held: [], errors: 0 });

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(true);
    expect(result.rowCount).toBe(5);
    expect(result.warning).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// #387 (REQ-613): the page is saved with the days it may judge
// ---------------------------------------------------------------------------

/** @requirements REQ-613 */
describe('REQ-613: the refresh saves the page with the days it judges', () => {
  it('judges the days of the page\'s week with a DC/PG visit, with the fetch time', async () => {
    const before = Date.now();
    await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    const [db, page] = saveDaytimePage.mock.calls[0];
    expect(db).toBe(MOCK_SUPABASE);
    expect(page.rows).toEqual([DC_ON_20TH, PG_ON_21ST]);
    expect(page.judged).toEqual(['2026-03-20', '2026-03-21']);
    expect(Date.parse(page.fetchedAt)).toBeGreaterThanOrEqual(before - 1);
    expect(Date.parse(page.fetchedAt)).toBeLessThanOrEqual(Date.now());
    expect(authenticatedFetch.mock.calls[0][0]).toMatch(/\/schedule\/days-7\/2026\/3\/20$/);
  });

  it('a page redirected to another week judges no day, and says so', async () => {
    authenticatedFetch.mockResolvedValue(makeHtmlResponse('<valid html>', 200, { redirected: true, url: 'https://site.example/schedule/days-7/2026/3/27' }));
    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(saveDaytimePage.mock.calls[0][1].judged).toEqual([]);
    expect(result.warning).toBe('Schedule fetched but no day judged (the page was redirected): removed visits stay on the roster until the next good read');
  });

  it('a page with a visit the parser couldn\'t read judges no day, and says so', async () => {
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [DC_ON_20TH], skipped: 1 });
    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(saveDaytimePage.mock.calls[0][1].judged).toEqual([]);
    expect(result.warning).toBe('Schedule fetched but no day judged (1 visit(s) unreadable): removed visits stay on the roster until the next good read');
  });

  it('held days are a warning naming each day', async () => {
    saveDaytimePage.mockResolvedValue({ upserted: 2, marked: 0, held: ['2026-03-19', '2026-03-20'], errors: 0 });
    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(result.refreshed).toBe(true);
    expect(result.warning).toBe('Schedule fetched, but 2026-03-19, 2026-03-20 would lose 2 or more visits, more than half of them: not marked (check the schedule page)');
  });

  it('a failed save is reported even when the page parsed no visits', async () => {
    authenticatedFetch.mockResolvedValue(makeHtmlResponse(SMALL_HTML));
    parseDaytimeSchedulePageDetailed.mockReturnValue({ rows: [], skipped: 0 });
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 1 });
    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(result.warning).toBe('Schedule fetched but saving it failed: the roster uses the last saved data');
  });

  it('a failed save is not a refresh, and is a warning', async () => {
    saveDaytimePage.mockResolvedValue({ upserted: 0, marked: 0, held: [], errors: 1 });
    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);
    expect(result.refreshed).toBe(false);
    expect(result.warning).toBe('Schedule fetched but saving it failed: the roster uses the last saved data');
  });
});

// ---------------------------------------------------------------------------
// Exit path 7: unexpected error caught by outer try/catch
// ---------------------------------------------------------------------------

describe('exit path 7: unexpected outer error', () => {
  it('returns { refreshed: false } with unexpected error warning when the parse throws', async () => {
    parseDaytimeSchedulePageDetailed.mockImplementation(() => {
      throw new Error('parse crash');
    });
    authenticatedFetch.mockResolvedValue(makeHtmlResponse('<valid html>'));

    const result = await refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE);

    expect(result.refreshed).toBe(false);
    expect(result.rowCount).toBe(0);
    expect(result.warning).toMatch(/Unexpected refresh error/);
    expect(result.warning).toMatch(/parse crash/);
  });

  it('never throws — always returns an object', async () => {
    saveDaytimePage.mockRejectedValue(new Error('DB exploded'));

    await expect(refreshDaytimeSchedule(MOCK_SUPABASE, TEST_DATE)).resolves.toMatchObject({
      refreshed: expect.any(Boolean),
      rowCount: expect.any(Number),
    });
  });
});
