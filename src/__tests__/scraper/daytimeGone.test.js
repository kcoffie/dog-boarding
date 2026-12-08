/**
 * #387: which days a schedule page may judge, and saving it (REQ-613). Expected values come from the
 * design note (docs/specs/387-stale-daytime-rows-design-note.md, "What a page may judge"), worked out
 * by hand. Page blocks follow the recorded shape: data-ts is the visit's start as a site clock value
 * (a DC row on 12-08 at 8am is 2026-12-08T08:00:00Z), names are synthetic.
 * @requirements REQ-613
 */
import { describe, it, expect, vi } from 'vitest';
import {
  parseDaytimeSchedulePageDetailed, pageWeek, judgedDates, wasRedirected, saveDaytimePage,
} from '../../lib/scraper/daytimeSchedule.js';

const ts = (iso) => Date.parse(iso) / 1000;
const block = ({ id = 'C63QhAAA', dayTs = ts('2026-12-08T08:00:00Z'), cat = 5634, href = `/schedule/a/${id}/${dayTs}`, dataTs } = {}) => `
<a href="${href}" data-id="${id}" data-series="S-${id}" data-ts="${dataTs ?? dayTs}" data-start="${dayTs}" data-status="1"
   class="day-event ew-61023 cat-${cat} ser-10692">
  <span class="day-event-title">DC:FT</span>
  <div class="event-pet-wrapper" data-pet="10008"><span class="event-pet">Synthetic</span></div>
</a>`;

describe('REQ-613: the parser counts the visits it skips', () => {
  it('a page it reads in full has no skip', () => {
    const { rows, skipped } = parseDaytimeSchedulePageDetailed(block({ id: 'A' }) + block({ id: 'B', cat: 7431 }));
    expect(rows.map((r) => r.external_id)).toEqual(['A', 'B']);
    expect(skipped).toBe(0);
  });

  it('an appointment link with an empty data-id is a skip', () => {
    const { rows, skipped } = parseDaytimeSchedulePageDetailed(block({ id: '', href: '/schedule/a/X/1' }) + block({ id: 'B' }));
    expect(rows.map((r) => r.external_id)).toEqual(['B']);
    expect(skipped).toBe(1);
  });

  it('a visit with an unreadable data-ts is a skip', () => {
    const { skipped } = parseDaytimeSchedulePageDetailed(block({ id: 'A', dataTs: 'soon' }));
    expect(skipped).toBe(1);
  });

  it('a link that is not an appointment is not a skip', () => {
    const { rows, skipped } = parseDaytimeSchedulePageDetailed('<a href="/clients/9" data-id="nav">x</a>' + block({ id: 'B' }));
    expect(rows).toHaveLength(1);
    expect(skipped).toBe(0);
  });

  it("a visit's day is the San Francisco date of its start", () => {
    const { rows } = parseDaytimeSchedulePageDetailed(block({ dayTs: ts('2026-12-08T23:30:00Z') }));
    expect(rows[0].appointment_date).toBe('2026-12-08');
  });
});

describe('REQ-613: a page shows Sunday to Saturday of the date its URL was built from', () => {
  it('Tue 12-08 → Sun 12-06 to Sat 12-12', () => {
    expect(pageWeek(new Date(2026, 11, 8))).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12']);
  });

  it('a Sunday starts its own week; a Saturday ends it', () => {
    expect(pageWeek(new Date(2026, 11, 13))[0]).toBe('2026-12-13');
    expect(pageWeek(new Date(2026, 11, 12))[0]).toBe('2026-12-06');
  });

  it('across a month and a year', () => {
    expect(pageWeek(new Date(2026, 11, 31))).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });
});

describe('REQ-613: the days a page may judge', () => {
  const page = (rows, extra = {}) => ({ rows, skipped: 0, redirected: false, pageDate: new Date(2026, 11, 8), ...extra });
  const row = (day, cat = 'DC') => ({ appointment_date: day, service_category: cat });

  it('the days of its week on which it shows a DC or PG visit, sorted, once each', () => {
    expect(judgedDates(page([row('2026-12-09'), row('2026-12-07', 'PG'), row('2026-12-09')]))).toEqual(['2026-12-07', '2026-12-09']);
  });

  it('never a day outside its week (an open visit dated earlier)', () => {
    expect(judgedDates(page([row('2026-12-04'), row('2026-12-13'), row('2026-12-08')]))).toEqual(['2026-12-08']);
  });

  it('never a day with only a Boarding or an unknown-category visit', () => {
    expect(judgedDates(page([row('2026-12-08', 'Boarding'), row('2026-12-09', null)]))).toEqual([]);
  });

  it('a day of the week with no visit on the page is not judged', () => {
    expect(judgedDates(page([row('2026-12-08')]))).not.toContain('2026-12-10');
  });

  it('nothing when the fetch was redirected', () => {
    expect(judgedDates(page([row('2026-12-08')], { redirected: true }))).toEqual([]);
  });

  it('nothing when the parser skipped a visit', () => {
    expect(judgedDates(page([row('2026-12-08')], { skipped: 1 }))).toEqual([]);
  });
});

describe('REQ-613: a redirected fetch', () => {
  const asked = 'https://site.example/schedule/days-7/2026/12/8';
  const date = new Date(2026, 11, 8);

  it('not redirected: the same URL, or no URL (the browser proxy path)', () => {
    expect(wasRedirected({ redirected: false, url: asked }, asked, date)).toBe(false);
    expect(wasRedirected({}, asked, date)).toBe(false);
  });

  it('to another week', () => {
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/13' }, asked, date)).toBe(true);
  });

  it('to a page that is not a week', () => {
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule' }, asked, date)).toBe(true);
  });

  it('a different final URL counts even when redirected is not set', () => {
    expect(wasRedirected({ url: 'https://site.example/schedule/days-7/2026/11/29' }, asked, date)).toBe(true);
  });

  it('a query string on the same week is the same page; an extra path segment is not a week page', () => {
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/8?view=all' }, asked, date)).toBe(false);
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/8/login' }, asked, date)).toBe(true);
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/8x' }, asked, date)).toBe(true);
  });

  it('to the same week under another day is the same page', () => {
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/6' }, asked, date)).toBe(false);
    expect(wasRedirected({ redirected: true, url: 'https://site.example/schedule/days-7/2026/12/12/' }, asked, date)).toBe(false);
  });
});

describe('REQ-613: saving a page', () => {
  const rows = [{ external_id: 'A', appointment_date: '2026-12-08', service_category: 'DC' }];

  it('calls the database function with the rows, the judged days and the fetch time', async () => {
    const rpc = vi.fn(async () => ({ data: { upserted: 1, marked: 2, held: ['2026-12-09'] }, error: null }));
    const out = await saveDaytimePage({ rpc }, { rows, judged: ['2026-12-08', '2026-12-09'], fetchedAt: '2026-12-08T16:00:00.000Z' });
    expect(rpc).toHaveBeenCalledWith('sync_daytime_page', { p_rows: rows, p_judged_dates: ['2026-12-08', '2026-12-09'], p_fetched_at: '2026-12-08T16:00:00.000Z' });
    expect(out).toEqual({ upserted: 1, marked: 2, held: ['2026-12-09'], errors: 0 });
  });

  it('a database error is reported as one error, never thrown', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'down', code: '500' } }));
    expect(await saveDaytimePage({ rpc }, { rows, judged: [], fetchedAt: '2026-12-08T16:00:00.000Z' })).toEqual({ upserted: 0, marked: 0, held: [], errors: 1 });
  });

  it('no result from the database is a failed save, never a crash', async () => {
    for (const data of [null, 'ok']) {
      const rpc = vi.fn(async () => ({ data, error: null }));
      expect(await saveDaytimePage({ rpc }, { rows, judged: [], fetchedAt: '2026-12-08T16:00:00.000Z' })).toEqual({ upserted: 0, marked: 0, held: [], errors: 1 });
    }
  });

  it('missing counts read as zero', async () => {
    const rpc = vi.fn(async () => ({ data: { held: ['2026-12-09'] }, error: null }));
    expect(await saveDaytimePage({ rpc }, { rows, judged: [], fetchedAt: '2026-12-08T16:00:00.000Z' })).toEqual({ upserted: 0, marked: 0, held: ['2026-12-09'], errors: 0 });
  });

  it('no held list from the database reads as none held', async () => {
    const rpc = vi.fn(async () => ({ data: { upserted: 1, marked: 0 }, error: null }));
    expect((await saveDaytimePage({ rpc }, { rows, judged: [], fetchedAt: '2026-12-08T16:00:00.000Z' })).held).toEqual([]);
  });
});
