/**
 * Tests for the Picture of the Day data layer (v4.1).
 * @requirements REQ-610, REQ-611, REQ-612
 *
 * getPictureOfDay, hashPicture, shouldSendNotification are all pure functions
 * (or accept an injected supabase client). Tests use fixture data and a
 * minimal supabase mock — no real DB connections needed.
 *
 * @requirements REQ-v4.1
 */

import { describe, it, expect } from 'vitest';
import {
  parseDateParam,
  getPictureOfDay,
  hashPicture,
  shouldSendNotification,
  queryBoarders,
} from '../lib/pictureOfDay.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DATE = '2026-03-05'; // Thursday
const YEST = '2026-03-04';
const MONDAY = '2026-03-09';
const MONDAY_YEST = '2026-03-08';
const TUESDAY = '2026-03-10';
const TUESDAY_YEST = '2026-03-09';

/** Build a minimal daytime_appointment row for test purposes. */
function appt(overrides = {}) {
  return {
    external_id: 'TEST001',
    series_id: 'SRS001',
    worker_external_id: 61023, // Charlie
    pet_names: ['Benny'],
    client_name: 'Kate Coffie',
    service_category: 'DC',
    title: 'DC:FT',
    ...overrides,
  };
}

/**
 * Build a minimal Supabase mock that returns the given row arrays for each query.
 *
 * The mock routes by table name:
 *   'workers'              → workerRows
 *   'boardings'            → boarderRows (new: queryBoarders uses boardings table)
 *   'daytime_appointments' → todayRows by default; yestRows when the last .eq()
 *                            sets appointment_date to yestDateStr
 *
 * This is intentionally minimal — only the fields used by getPictureOfDay.
 *
 * boarderRows format: [{ booking_status: string|null, dogs: { name: string } }]
 */
function buildSupaMock({ todayRows = [], yestRows = [], workerRows = [], boarderRows = [], yestDateStr = YEST } = {}) {
  const buildChain = (rows) => {
    const chain = {
      select: () => chain,
      eq: (col, val) => {
        if (col === 'appointment_date' && val === yestDateStr) {
          chain._rows = yestRows;
        }
        return chain;
      },
      lt:  () => chain,
      gte: () => chain,
      not: () => chain,
      in: () => chain,
      // As Postgres does: is('gone_at', null) keeps the rows still on the schedule (#387)
      is: (col, val) => {
        if (col === 'gone_at' && val === null) chain._rows = chain._rows.filter((r) => !r.gone_at);
        return chain;
      },
      order: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
      then: undefined,
      _rows: rows,
    };

    // Make the chain awaitable — resolves to { data: _rows, error: null }
    chain[Symbol.asyncIterator] = undefined;
    Object.defineProperty(chain, 'then', {
      get() {
        return (resolve) => resolve({ data: this._rows, error: null });
      },
    });

    return chain;
  };

  return {
    from: (table) => {
      if (table === 'workers') return buildChain(workerRows);
      if (table === 'boardings') return buildChain(boarderRows);
      // daytime_appointments — default to todayRows; eq() intercepts yesterday
      return buildChain(todayRows);
    },
  };
}

// ---------------------------------------------------------------------------
// parseDateParam
// ---------------------------------------------------------------------------

describe('parseDateParam', () => {
  it('parses a valid YYYY-MM-DD string into a local midnight Date', () => {
    const date = parseDateParam('2026-03-05');
    expect(date.getFullYear()).toBe(2026);
    expect(date.getMonth()).toBe(2); // 0-indexed
    expect(date.getDate()).toBe(5);
  });

  it('throws for an empty string', () => {
    expect(() => parseDateParam('')).toThrow('Invalid date param');
  });

  it('throws for a non-date string', () => {
    expect(() => parseDateParam('not-a-date')).toThrow('Invalid date param');
  });

  it('throws for a partial date', () => {
    expect(() => parseDateParam('2026-03')).toThrow('Invalid date param');
  });
});

// ---------------------------------------------------------------------------
// hashPicture
// ---------------------------------------------------------------------------

describe('hashPicture', () => {
  it('returns a string', () => {
    const data = { date: DATE, workers: [], boarders: [] };
    expect(typeof hashPicture(data)).toBe('string');
  });

  it('returns the same hash for identical data', () => {
    const data = {
      date: DATE,
      workers: [{ workerId: 61023, dogs: [{ series_id: 'SRS001', pet_names: ['Benny'] }] }],
      boarders: [{ name: 'Millie', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z' }],
    };
    expect(hashPicture(data)).toBe(hashPicture(data));
  });

  it('returns a different hash when a dog is added', () => {
    const base = { date: DATE, workers: [], boarders: [] };
    const changed = {
      date: DATE,
      workers: [{ workerId: 61023, dogs: [{ series_id: 'SRS001', pet_names: ['Benny'] }] }],
      boarders: [],
    };
    expect(hashPicture(base)).not.toBe(hashPicture(changed));
  });

  it('returns a different hash when boarders change (boarders included as of J-1/v6)', () => {
    // Boarders are rendered in the Q Boarding box (R-1) — boarder changes must trigger a resend.
    const base = { date: DATE, workers: [], boarders: [{ name: 'Benny', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' }] };
    const changed = { date: DATE, workers: [], boarders: [{ name: 'Millie', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' }] };
    expect(hashPicture(base)).not.toBe(hashPicture(changed));
  });

  it('returns the same hash regardless of boarder order (sorted by name)', () => {
    const a = {
      date: DATE, workers: [],
      boarders: [
        { name: 'Zoe', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' },
        { name: 'Apple', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' },
      ],
    };
    const b = {
      date: DATE, workers: [],
      boarders: [
        { name: 'Apple', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' },
        { name: 'Zoe', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z' },
      ],
    };
    expect(hashPicture(a)).toBe(hashPicture(b));
  });

  it('returns the same hash regardless of lastSyncedAt (timestamp must not trigger resend)', () => {
    const a = { date: DATE, workers: [], boarders: [], lastSyncedAt: '2026-03-05T15:03:00Z' };
    const b = { date: DATE, workers: [], boarders: [], lastSyncedAt: null };
    expect(hashPicture(a)).toBe(hashPicture(b));
  });
});

// ---------------------------------------------------------------------------
// shouldSendNotification
// ---------------------------------------------------------------------------

describe('shouldSendNotification', () => {
  const data = { date: DATE, workers: [], boarders: [], hasUpdates: false };

  it('always sends for 4am window regardless of hash', () => {
    const hash = hashPicture(data);
    const result = shouldSendNotification('4am', data, hash);
    expect(result.shouldSend).toBe(true);
    expect(result.reason).toBe('first_send_of_day');
  });

  it('sends for 7am when there is no baseline hash', () => {
    const result = shouldSendNotification('7am', data, null);
    expect(result.shouldSend).toBe(true);
    expect(result.reason).toBe('no_baseline');
  });

  it('skips for 7am when hash is unchanged', () => {
    const hash = hashPicture(data);
    const result = shouldSendNotification('7am', data, hash);
    expect(result.shouldSend).toBe(false);
    expect(result.reason).toBe('no_change');
  });

  it('sends for 8:30am when hash changed', () => {
    // Baseline hash has a worker with a dog; current data has no workers — genuine diff.
    const oldHash = hashPicture({
      date: DATE,
      workers: [{ workerId: 61023, dogs: [{ series_id: 'SRS001', pet_names: ['Benny'] }] }],
      boarders: [],
    });
    // data = { date: DATE, workers: [], boarders: [], hasUpdates: false } — no workers
    const result = shouldSendNotification('8:30am', data, oldHash);
    expect(result.shouldSend).toBe(true);
    expect(result.reason).toBe('data_changed');
  });

  it('throws for an invalid window value', () => {
    expect(() => shouldSendNotification('9am', data, null)).toThrow('Invalid window');
  });

  it('returns currentHash in all cases', () => {
    const result = shouldSendNotification('4am', data, null);
    expect(typeof result.currentHash).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// getPictureOfDay — diff logic
// ---------------------------------------------------------------------------

describe('getPictureOfDay diff logic', () => {
  it('marks a dog as added when series_id is new today', async () => {
    const todayAppt = appt({ series_id: 'NEW001', pet_names: ['Benny'] });
    const supa = buildSupaMock({ todayRows: [todayAppt], yestRows: [], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const worker = result.workers[0];
    expect(worker.dogs[0].isAdded).toBe(true);
    expect(worker.dogs[0].isRemoved).toBe(false);
    expect(worker.addedCount).toBe(1);
  });

  it('marks a dog as removed when series_id was yesterday but not today', async () => {
    const yestAppt = appt({ series_id: 'GONE001', pet_names: ['Tasha'], client_name: 'See' });
    const supa = buildSupaMock({ todayRows: [], yestRows: [yestAppt], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const worker = result.workers[0];
    const removedDog = worker.dogs.find(d => d.isRemoved);
    expect(removedDog).toBeDefined();
    expect(removedDog.pet_names).toEqual(['Tasha']);
    expect(worker.removedCount).toBe(1);
  });

  it('marks a dog as unchanged when series_id appears in both days', async () => {
    const sharedAppt = appt({ series_id: 'SAME001', pet_names: ['Benny'] });
    const supa = buildSupaMock({ todayRows: [sharedAppt], yestRows: [sharedAppt], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const worker = result.workers[0];
    expect(worker.dogs[0].isAdded).toBe(false);
    expect(worker.dogs[0].isRemoved).toBe(false);
    expect(worker.addedCount).toBe(0);
    expect(worker.removedCount).toBe(0);
  });

  /** @requirements REQ-613 */
  it('a visit the schedule no longer shows is not on the roster (#387, REQ-613)', async () => {
    const current = appt({ series_id: 'CUR001', pet_names: ['Milo'] });
    const gone = appt({ external_id: 'GONE01', series_id: 'GON001', pet_names: ['Tasha'], gone_at: '2026-03-05T16:00:00Z' });
    const supa = buildSupaMock({ todayRows: [current, gone], yestRows: [current], workerRows: [] });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.workers[0].dogs.map((d) => d.pet_names)).toEqual([['Milo']]);
  });

  it('sorts dogs: added → removed → unchanged', async () => {
    const unchanged = appt({ series_id: 'UNC001', pet_names: ['Milo'] });
    const added = appt({ series_id: 'ADD001', pet_names: ['Rex'] });
    const removed = appt({ series_id: 'REM001', pet_names: ['Tasha'] });

    const supa = buildSupaMock({
      todayRows: [unchanged, added],
      yestRows: [unchanged, removed],
      workerRows: [],
    });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const dogs = result.workers[0].dogs;
    expect(dogs[0].isAdded).toBe(true);
    expect(dogs[1].isRemoved).toBe(true);
    expect(dogs[2].isAdded).toBe(false);
    expect(dogs[2].isRemoved).toBe(false);
  });

  it('sorts dogs alphabetically within each tier (stable secondary sort)', async () => {
    // Three removed dogs returned by DB in non-alpha order.
    // After sort: tier order first (removed), then alpha within tier.
    const zoe  = appt({ series_id: 'REM_Z', pet_names: ['Zoe'],   worker_external_id: 61023 });
    const anna = appt({ series_id: 'REM_A', pet_names: ['Anna'],  worker_external_id: 61023 });
    const milo = appt({ series_id: 'REM_M', pet_names: ['Milo'],  worker_external_id: 61023 });

    // Pass in Z→A→M order so the test would fail without the secondary sort.
    const supa = buildSupaMock({ todayRows: [], yestRows: [zoe, anna, milo], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const names = result.workers[0].dogs.map(d => d.pet_names[0]);
    expect(names).toEqual(['Anna', 'Milo', 'Zoe']);
  });

  it('hash is stable when DB returns same dogs in different order (no false UPDATED!)', async () => {
    // Simulate two DB responses returning the same removed dogs in different order.
    const gizmo = appt({ series_id: 'REM_F', pet_names: ['Gizmo'], worker_external_id: 61023 });
    const taco  = appt({ series_id: 'REM_O', pet_names: ['Taco'],  worker_external_id: 61023 });

    const supaOrder1 = buildSupaMock({ todayRows: [], yestRows: [gizmo, taco], workerRows: [] });
    const supaOrder2 = buildSupaMock({ todayRows: [], yestRows: [taco, gizmo], workerRows: [] });

    const date = parseDateParam(DATE);
    const result1 = await getPictureOfDay(supaOrder1, date);
    const result2 = await getPictureOfDay(supaOrder2, date);

    expect(hashPicture(result1)).toBe(hashPicture(result2));
  });

  it('treats null series_id dogs as unchanged (conservative)', async () => {
    const noSeries = appt({ series_id: null, pet_names: ['Bandit'] });
    const supa = buildSupaMock({ todayRows: [noSeries], yestRows: [], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    const dog = result.workers[0].dogs[0];
    expect(dog.isAdded).toBe(false);
    expect(dog.isRemoved).toBe(false);
  });

  it('sets hasUpdates true when any worker has adds or removes', async () => {
    const added = appt({ series_id: 'NEW002', pet_names: ['Buddy'] });
    const supa = buildSupaMock({ todayRows: [added], yestRows: [], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    expect(result.hasUpdates).toBe(true);
  });

  it('sets hasUpdates false when all dogs are unchanged', async () => {
    const same = appt({ series_id: 'SAME002', pet_names: ['Luna'] });
    const supa = buildSupaMock({ todayRows: [same], yestRows: [same], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    expect(result.hasUpdates).toBe(false);
  });

  it('Monday: all dogs have isAdded: false and isRemoved: false regardless of yesterday data', async () => {
    // Dog has a series_id not present yesterday — on a non-Monday this would be isAdded: true.
    // On Monday, skipDiff=true suppresses the diff so all dogs appear unchanged.
    const todayAppt = appt({ series_id: 'NEW_MON', pet_names: ['Benny'] });
    const supa = buildSupaMock({
      todayRows: [todayAppt],
      yestRows: [],
      workerRows: [],
      yestDateStr: MONDAY_YEST,
    });

    const date = parseDateParam(MONDAY);
    const result = await getPictureOfDay(supa, date);

    const dog = result.workers[0].dogs[0];
    expect(dog.isAdded).toBe(false);
    expect(dog.isRemoved).toBe(false);
  });

  it('Monday: hasUpdates is false even when dogs differ from yesterday', async () => {
    const todayAppt = appt({ series_id: 'NEW_MON2', pet_names: ['Rex'] });
    const supa = buildSupaMock({
      todayRows: [todayAppt],
      yestRows: [],
      workerRows: [],
      yestDateStr: MONDAY_YEST,
    });

    const date = parseDateParam(MONDAY);
    const result = await getPictureOfDay(supa, date);

    expect(result.hasUpdates).toBe(false);
  });

  it('Tuesday: same scenario returns isAdded: true (skipDiff not active on non-Monday)', async () => {
    // Same dog with series_id, empty yesterday — on Tuesday this should be isAdded: true.
    const todayAppt = appt({ series_id: 'NEW_TUE', pet_names: ['Benny'] });
    const supa = buildSupaMock({
      todayRows: [todayAppt],
      yestRows: [],
      workerRows: [],
      yestDateStr: TUESDAY_YEST,
    });

    const date = parseDateParam(TUESDAY);
    const result = await getPictureOfDay(supa, date);

    const dog = result.workers[0].dogs[0];
    expect(dog.isAdded).toBe(true);
    expect(dog.isRemoved).toBe(false);
    expect(result.hasUpdates).toBe(true);
  });

  it('excludes worker 0 (boardings bucket) from the workers list', async () => {
    const boardingAppt = appt({ worker_external_id: 0, service_category: 'Boarding' });
    // This shouldn't appear since we filter service_category IN ('DC','PG'), but
    // defensively test that worker_external_id 0 is excluded from workers array.
    const supa = buildSupaMock({ todayRows: [boardingAppt], yestRows: [], workerRows: [] });

    const date = parseDateParam(DATE);
    const result = await getPictureOfDay(supa, date);

    expect(result.workers.every(w => w.workerId !== 0)).toBe(true);
  });

  it('boarders: returns dog objects from boardings table (not daytime_appointments)', async () => {
    const boarderRows = [
      { booking_status: 'confirmed', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Nutmeg' } },
      { booking_status: null,        arrival_datetime: '2026-04-28T00:00:00Z', departure_datetime: '2026-05-01T00:00:00Z', dogs: { name: 'Cinder' } },
    ];
    const supa = buildSupaMock({ boarderRows });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.boarders).toHaveLength(2);
    expect(result.boarders.map(b => b.name)).toContain('Nutmeg');
    expect(result.boarders.map(b => b.name)).toContain('Cinder');
    expect(result.boarders[0]).toHaveProperty('arrival_datetime');
    expect(result.boarders[0]).toHaveProperty('departure_datetime');
  });

  /** @requirements REQ-111 */
  it('boarders: excludes a request canceled or declined on the site, as the sync spells them (#399)', async () => {
    const boarderRows = [
      { booking_status: 'confirmed', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Nutmeg' } },
      { booking_status: 'canceled', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Ghost' } },
      { booking_status: 'declined', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Shadow' } },
    ];
    const supa = buildSupaMock({ boarderRows });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.boarders).toHaveLength(1);
    expect(result.boarders[0].name).toBe('Nutmeg');
  });

  /** @requirements REQ-108 */
  it('boarders: a boarding marked gone (cancelled_at) is not on the roster (#322)', async () => {
    // Reconciliation sets cancelled_at and leaves booking_status confirmed.
    const boarderRows = [
      { booking_status: 'confirmed', cancelled_at: null, arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Nutmeg' } },
      { booking_status: 'confirmed', cancelled_at: '2026-04-28T21:50:00Z', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Ghost' } },
    ];
    const supa = buildSupaMock({ boarderRows });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.boarders.map(b => b.name)).toEqual(['Nutmeg']);
  });

  /** @requirements REQ-108 */
  it('boarders: the query reads cancelled_at, so the gone filter has something to check (#322)', async () => {
    let selected = '';
    const chain = {
      select: (s) => { selected = s; return chain; },
      lt: () => chain,
      gte: async () => ({ data: [], error: null }),
    };

    await queryBoarders({ from: () => chain }, DATE);

    expect(selected.split(',').map(c => c.trim())).toContain('cancelled_at');
  });

  it('boarders: deduplicates dogs that appear in multiple boarding rows', async () => {
    // Mirrors the Annie/Tracy bug: AGYD gave two appointment IDs for the same stay,
    // causing the sync to create two boarding rows for the same dog.
    const boarderRows = [
      { booking_status: 'confirmed', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Annie' } },
      { booking_status: 'confirmed', arrival_datetime: '2026-04-29T00:00:00Z', departure_datetime: '2026-05-02T00:00:00Z', dogs: { name: 'Annie' } },
    ];
    const supa = buildSupaMock({ boarderRows });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.boarders).toHaveLength(1);
    expect(result.boarders[0].name).toBe('Annie');
  });

  it('boarders: returns empty array when no boardings overlap', async () => {
    const supa = buildSupaMock({ boarderRows: [] });

    const result = await getPictureOfDay(supa, parseDateParam(DATE));

    expect(result.boarders).toEqual([]);
  });
});
