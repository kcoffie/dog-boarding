/**
 * #387: the Integration Check compares today's daytime visits both ways, on San Francisco's date.
 * Expected values from the design note (item 5 of "What changes"), worked out by hand. DOM visits
 * carry data-ts as a site clock value (8am on 12-08 is 2026-12-08T08:00:00Z); names are synthetic.
 * @requirements REQ-613, REQ-620
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { compareDaytimeResults, siteToday, queryDbDaytimeAppointments } from '../../scripts/integration-check.js';

const ts = (iso) => Date.parse(iso) / 1000;
const dom = (id, iso, petName = 'Synthetic') => ({ id, dayTs: ts(iso), title: 'DC:FT', petName });
const db = (id, petName = 'Synthetic') => ({ external_id: id, title: 'DC:FT', petName });

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe("REQ-620: today is San Francisco's date", () => {
  it('the 00:00 UTC run (4pm the day before in San Francisco) checks that day, not the next', () => {
    expect(siteToday(new Date('2026-12-09T00:30:00Z'))).toBe('2026-12-08');
  });

  it('the 16:00 UTC run (8am) checks the same day', () => {
    expect(siteToday(new Date('2026-12-08T16:00:00Z'))).toBe('2026-12-08');
  });
});

describe('REQ-613: daytime visits compared both ways', () => {
  it('passes when the schedule and the database hold the same visits today', () => {
    const out = compareDaytimeResults([dom('A', '2026-12-08T08:00:00Z'), dom('B', '2026-12-08T09:00:00Z')], [db('A'), db('B')], '2026-12-08');
    expect(out).toEqual({ passed: true, issues: [], domCount: 2, dbCount: 2 });
  });

  it('a visit on the schedule but not in the database is an issue', () => {
    const out = compareDaytimeResults([dom('A', '2026-12-08T08:00:00Z', 'Ace')], [], '2026-12-08');
    expect(out.issues).toEqual(['Daytime missing from DB: Ace — DC:FT (A)']);
    expect(out.passed).toBe(false);
  });

  it('a current database row the schedule no longer shows is an issue', () => {
    const out = compareDaytimeResults([dom('A', '2026-12-08T08:00:00Z')], [db('A'), db('Z', 'Zed')], '2026-12-08');
    expect(out.issues).toEqual(['In the database but not on the schedule: Zed — DC:FT (Z)']);
  });

  it('only today counts: visits on other days of the page are left out', () => {
    const out = compareDaytimeResults([dom('A', '2026-12-08T08:00:00Z'), dom('B', '2026-12-09T08:00:00Z')], [db('A')], '2026-12-08');
    expect(out).toEqual({ passed: true, issues: [], domCount: 1, dbCount: 1 });
  });

  it("a recurring ID shown on an earlier day still counts for today's occurrence", () => {
    const out = compareDaytimeResults([dom('R', '2026-12-07T08:00:00Z'), dom('R', '2026-12-08T08:00:00Z')], [db('R')], '2026-12-08');
    expect(out.passed).toBe(true);
    expect(out.domCount).toBe(1);
  });

  it('a late-evening visit is on its San Francisco day', () => {
    const out = compareDaytimeResults([dom('L', '2026-12-08T23:30:00Z')], [db('L')], '2026-12-08');
    expect(out.domCount).toBe(1);
  });

  it('an empty schedule column with rows in the database is one issue, not one per row', () => {
    const out = compareDaytimeResults([dom('B', '2026-12-09T08:00:00Z')], [db('A'), db('C')], '2026-12-08');
    expect(out.issues).toEqual(['The schedule shows no daytime visits today, but the database has 2']);
  });

  it('nothing on either side passes', () => {
    expect(compareDaytimeResults([], [], '2026-12-08')).toEqual({ passed: true, issues: [], domCount: 0, dbCount: 0 });
  });
});

describe('REQ-613: the database side is the current DC/PG rows for the given day', () => {
  function fakeDb(result) {
    const calls = [];
    const chain = new Proxy({}, {
      get(_t, name) {
        if (name === 'then') return (resolve) => resolve(result);
        return (...args) => { calls.push([name, ...args]); return chain; };
      },
    });
    return { db: { from: (t) => { calls.push(['from', t]); return chain; } }, calls };
  }

  it('asks for that day, DC/PG, not gone, with pet names', async () => {
    const { db, calls } = fakeDb({ data: [], error: null });
    await queryDbDaytimeAppointments(db, '2026-12-08');
    expect(calls).toEqual([
      ['from', 'daytime_appointments'],
      ['select', 'external_id, service_category, title, pet_names'],
      ['eq', 'appointment_date', '2026-12-08'],
      ['in', 'service_category', ['DC', 'PG']],
      ['is', 'gone_at', null],
    ]);
  });

  it('labels a row with its pet names', async () => {
    const { db } = fakeDb({ data: [{ external_id: 'A', service_category: 'DC', title: 'DC:FT', pet_names: ['Ace', 'Bo'] }, { external_id: 'B', service_category: 'PG', title: 'PG', pet_names: null }], error: null });
    expect(await queryDbDaytimeAppointments(db, '2026-12-08')).toEqual([
      { external_id: 'A', service_category: 'DC', title: 'DC:FT', petName: 'Ace, Bo' },
      { external_id: 'B', service_category: 'PG', title: 'PG', petName: '' },
    ]);
  });

  it('no data is no rows; an error is thrown', async () => {
    expect(await queryDbDaytimeAppointments(fakeDb({ data: null, error: null }).db, '2026-12-08')).toEqual([]);
    await expect(queryDbDaytimeAppointments(fakeDb({ data: null, error: new Error('down') }).db, '2026-12-08')).rejects.toThrow('down');
  });
});
