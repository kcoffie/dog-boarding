// @vitest-environment jsdom
/**
 * #396: a night edit that matches no row (the night was cleared or re-set in another tab, or its
 * employee deleted, since the page loaded) must not look saved. Expected behaviour from REQ-033.
 * @requirements REQ-033
 *
 * Supabase is the boundary: the fake records each write and answers with the rows it changed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// One user object for every render: a new one each time would re-run the fetch effect forever
// gone: the night was cleared or re-set elsewhere, so a write by its old id changes nothing.
// otherByDb: what another tab already saved on the row (the database's row, not this tab's).
const db = vi.hoisted(() => ({ rows: [], gone: true, nullAnswer: false, otherByDb: {}, writes: [], tables: [], error: null, auth: { user: { id: 'u1' } } }));
const answer = vi.hoisted(() => (id, values) => {
  if (db.error) return { data: null, error: db.error };
  if (db.nullAnswer) return { data: null, error: null };
  if (db.gone) return { data: [], error: null };
  const row = db.rows.find((r) => r.id === id);
  return { data: [{ ...row, ...db.otherByDb, ...values }], error: null };
});
vi.mock('../../context/AuthContext', () => ({ useAuth: () => db.auth }));

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: vi.fn((table) => (db.tables.push(table), {
      select: vi.fn(() => Promise.resolve({ data: db.rows, error: null })),
      update: vi.fn((values) => ({
        eq: vi.fn((col, id) => ({
          select: vi.fn((cols) => {
            db.writes.push({ op: 'update', values, col, id, cols });
            return Promise.resolve(answer(id, values));
          }),
        })),
      })),
      delete: vi.fn(() => ({
        eq: vi.fn((col, id) => ({
          select: vi.fn((cols) => {
            db.writes.push({ op: 'delete', col, id, cols });
            return Promise.resolve(answer(id, {}));
          }),
        })),
      })),
    })),
  },
}));

import { useNightAssignments } from '../../hooks/useNightAssignments';
import { NIGHT_GONE_CODE, NIGHT_GONE_MESSAGE } from '../../utils/paidNights';

const employees = [{ id: 'e1', name: 'Avery' }, { id: 'e2', name: 'Blake' }];

async function loaded() {
  const hook = renderHook(() => useNightAssignments(employees));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook.result;
}
async function caught(fn) {
  let err = null;
  await act(async () => { try { await fn(); } catch (e) { err = e; } });
  return err;
}

describe('REQ-033: a night edit that matches no row is not shown as saved (#396)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.rows = [{ id: 'n1', date: '2026-12-01', employee_id: 'e1', worked_following_day: null }];
    db.gone = true;
    db.nullAnswer = false;
    db.otherByDb = {};
    db.writes = [];
    db.tables = [];
    db.error = null;
  });

  it('reassigning: the update asks for the changed row back by the night\'s id', async () => {
    db.gone = false;
    const result = await loaded();
    await act(async () => { await result.current.setNightAssignment('2026-12-01', 'Blake'); });
    expect(db.writes).toEqual([{ op: 'update', values: { employee_id: 'e2' }, col: 'id', id: 'n1', cols: 'id, employee_id, worked_following_day' }]);
  });

  it('reassigning, one row changed: shown as saved', async () => {
    db.gone = false;
    const result = await loaded();
    await act(async () => { await result.current.setNightAssignment('2026-12-01', 'Blake'); });
    expect(result.current.getNightAssignment('2026-12-01')).toBe('Blake');
  });

  it('reassigning, no row changed: refused with the night-gone code and message, screen unchanged', async () => {
    const result = await loaded();
    const err = await caught(() => result.current.setNightAssignment('2026-12-01', 'Blake'));
    expect(err?.code).toBe(NIGHT_GONE_CODE);
    expect(err?.message).toBe(NIGHT_GONE_MESSAGE);
    expect(result.current.getNightAssignment('2026-12-01')).toBe('Avery');
  });

  it('clearing: the delete asks for the deleted row back by the night\'s id', async () => {
    db.gone = false;
    const result = await loaded();
    await act(async () => { await result.current.setNightAssignment('2026-12-01', ''); });
    expect(db.writes).toEqual([{ op: 'delete', col: 'id', id: 'n1', cols: 'id' }]);
    expect(result.current.getNightAssignment('2026-12-01')).toBe('');
  });

  it('clearing, no row deleted: refused with the night-gone code, the night still shown', async () => {
    const result = await loaded();
    const err = await caught(() => result.current.setNightAssignment('2026-12-01', ''));
    expect(err?.code).toBe(NIGHT_GONE_CODE);
    expect(result.current.getNightAssignment('2026-12-01')).toBe('Avery');
  });

  it('a null answer (no rows) counts as no row changed', async () => {
    db.gone = false;
    db.nullAnswer = true;
    const result = await loaded();
    const err = await caught(() => result.current.setNightAssignment('2026-12-01', 'Blake'));
    expect(err?.code).toBe(NIGHT_GONE_CODE);
  });

  it('"worked following day", one row changed: shown as saved, asked back by id', async () => {
    db.gone = false;
    const result = await loaded();
    await act(async () => { await result.current.setWorkedFollowingDay('2026-12-01', true); });
    expect(db.writes).toEqual([{ op: 'update', values: { worked_following_day: true }, col: 'id', id: 'n1', cols: 'id, employee_id, worked_following_day' }]);
    expect(result.current.getWorkedFollowingDay('2026-12-01')).toBe(true);
  });

  it('reassigning shows "worked following day" as the database has it (another tab ticked it)', async () => {
    db.gone = false;
    db.otherByDb = { worked_following_day: true };
    const result = await loaded();
    await act(async () => { await result.current.setNightAssignment('2026-12-01', 'Blake'); });
    expect([result.current.getNightAssignment('2026-12-01'), result.current.getWorkedFollowingDay('2026-12-01')]).toEqual(['Blake', true]);
  });

  it('ticking shows the employee as the database has it (another tab reassigned the night)', async () => {
    db.gone = false;
    db.otherByDb = { employee_id: 'e2' };
    const result = await loaded();
    await act(async () => { await result.current.setWorkedFollowingDay('2026-12-01', true); });
    expect([result.current.getNightAssignment('2026-12-01'), result.current.getWorkedFollowingDay('2026-12-01')]).toEqual(['Blake', true]);
  });

  it('the saved row keeps its date on screen', async () => {
    db.gone = false;
    const result = await loaded();
    await act(async () => { await result.current.setNightAssignment('2026-12-01', 'Blake'); });
    expect(result.current.nightAssignments.map((a) => a.date)).toEqual(['2026-12-01']);
  });

  it('"worked following day", no row changed: refused with the night-gone code, unticked on screen', async () => {
    const result = await loaded();
    const err = await caught(() => result.current.setWorkedFollowingDay('2026-12-01', true));
    expect(err?.code).toBe(NIGHT_GONE_CODE);
    expect(err?.message).toBe(NIGHT_GONE_MESSAGE);
    expect(result.current.getWorkedFollowingDay('2026-12-01')).toBeNull();
  });

  describe('the rest of each write is unchanged', () => {
    beforeEach(() => {
      db.rows = [
        { id: 'n1', date: '2026-12-01', employee_id: 'e1', worked_following_day: null },
        { id: 'n2', date: '2026-12-02', employee_id: 'e1', worked_following_day: null },
      ];
      db.gone = false;
    });

    it('reassigning one night leaves the other nights as they were', async () => {
      const result = await loaded();
      await act(async () => { await result.current.setNightAssignment('2026-12-01', 'Blake'); });
      expect([result.current.getNightAssignment('2026-12-01'), result.current.getNightAssignment('2026-12-02')]).toEqual(['Blake', 'Avery']);
    });

    it('clearing one night leaves the other nights as they were', async () => {
      const result = await loaded();
      await act(async () => { await result.current.setNightAssignment('2026-12-01', ''); });
      expect([result.current.getNightAssignment('2026-12-01'), result.current.getNightAssignment('2026-12-02')]).toEqual(['', 'Avery']);
    });

    it('ticking one night leaves the other nights unticked', async () => {
      const result = await loaded();
      await act(async () => { await result.current.setWorkedFollowingDay('2026-12-01', true); });
      expect([result.current.getWorkedFollowingDay('2026-12-01'), result.current.getWorkedFollowingDay('2026-12-02')]).toEqual([true, null]);
    });

    it('editing the second night writes that night\'s row, not the first', async () => {
      db.gone = false;
      const result = await loaded();
      await act(async () => {
        await result.current.setNightAssignment('2026-12-02', 'Blake');
        await result.current.setWorkedFollowingDay('2026-12-02', true);
      });
      expect(db.writes.map((w) => w.id)).toEqual(['n2', 'n2']);
    });

    it('ticking a night with no assignment writes nothing', async () => {
      const result = await loaded();
      await act(async () => { await result.current.setWorkedFollowingDay('2026-12-09', true); });
      expect(db.writes).toEqual([]);
    });

    it('every write goes to the night_assignments table', async () => {
      const result = await loaded();
      await act(async () => {
        await result.current.setNightAssignment('2026-12-01', 'Blake');
        await result.current.setWorkedFollowingDay('2026-12-02', true);
        await result.current.setNightAssignment('2026-12-02', '');
      });
      expect(new Set(db.tables)).toEqual(new Set(['night_assignments']));
    });

    it.each([
      ['reassigning', (r) => r.setNightAssignment('2026-12-01', 'Blake')],
      ['clearing', (r) => r.setNightAssignment('2026-12-01', '')],
      ['ticking', (r) => r.setWorkedFollowingDay('2026-12-01', true)],
    ])('%s: a database error is passed on as it is, not as "changed in another tab"', async (_, write) => {
      db.error = Object.assign(new Error('permission denied'), { code: '42501' });
      const result = await loaded();
      const err = await caught(() => write(result.current));
      expect(err?.code).toBe('42501');
    });
  });
});

