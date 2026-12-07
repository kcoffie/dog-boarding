/**
 * Every row of a query, page by page (#314). Supabase is the boundary: the fake answers
 * `range(from, to)` the way PostgREST does, cut at the server's max-rows (1,000 on production).
 * Rows are synthetic.
 * @requirements REQ-036
 */
import { describe, it, expect } from 'vitest';
import { fetchAllRows, PAGE_SIZE } from '../lib/fetchAllRows.js';

const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `b${i + 1}` }));

/** A table as the server pages it: rows from..to inclusive, never more than maxRows. Records each ask. */
function table(all, maxRows = 1000) {
  const asked = [];
  const page = async (from, to) => {
    asked.push([from, to]);
    return { data: all.slice(from, Math.min(to + 1, from + maxRows)), error: null };
  };
  return { page, asked };
}

describe('REQ-036: every boarding row is loaded, past Supabase\'s 1,000 per answer', () => {
  it('the page size is Supabase\'s max-rows, 1,000', () => {
    expect(PAGE_SIZE).toBe(1000);
  });

  it('2,345 rows come back as 2,345, first and last included', async () => {
    const { page } = table(rows(2345));
    const got = await fetchAllRows(page);
    expect(got.length).toBe(2345);
    expect(got[0].id).toBe('b1');
    expect(got[2344].id).toBe('b2345');
  });

  it('asks for 0–999, 1000–1999, 2000–2999, then 2345–3344 (empty: the end)', async () => {
    const { page, asked } = table(rows(2345));
    await fetchAllRows(page);
    expect(asked).toEqual([[0, 999], [1000, 1999], [2000, 2999], [2345, 3344]]);
  });

  it('a server that answers 300 at a time still gives all 750 rows', async () => {
    const { page, asked } = table(rows(750), 300);
    const got = await fetchAllRows(page);
    expect(got.length).toBe(750);
    expect(asked.map(([from]) => from)).toEqual([0, 300, 600, 750]);
  });

  it('an empty table is one ask and no rows', async () => {
    const { page, asked } = table([]);
    expect(await fetchAllRows(page)).toEqual([]);
    expect(asked.length).toBe(1);
  });

  it('a page with no data (null) ends the list like an empty one', async () => {
    let calls = 0;
    const got = await fetchAllRows(async () => (calls++ === 0 ? { data: rows(2), error: null } : { data: null, error: null }));
    expect(got.map((r) => r.id)).toEqual(['b1', 'b2']);
  });

  it('an error on the second page is thrown, not a short list', async () => {
    const failure = { message: 'canceling statement due to statement timeout' };
    const { page } = table(rows(1500));
    const failing = (from, to) => (from === 0 ? page(from, to) : Promise.resolve({ data: null, error: failure }));
    await expect(fetchAllRows(failing)).rejects.toBe(failure);
  });

  it('a row that shifts onto the next page is kept once', async () => {
    // A row added between the two asks pushes b3 from page 1 onto page 2
    const answers = [
      [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }],
      [{ id: 'b3' }, { id: 'b4' }],
      [],
    ];
    let i = 0;
    const got = await fetchAllRows(async () => ({ data: answers[i++], error: null }), 3);
    expect(got.map((r) => r.id)).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('the first copy of a repeated row is the one kept', async () => {
    const answers = [[{ id: 'b1', v: 'first' }], [{ id: 'b1', v: 'second' }, { id: 'b2', v: 'x' }], []];
    let i = 0;
    const got = await fetchAllRows(async () => ({ data: answers[i++], error: null }), 1);
    expect(got.find((r) => r.id === 'b1').v).toBe('first');
  });

  it('a server that ignores the range stops with an error instead of looping forever', async () => {
    const same = rows(3);
    await expect(fetchAllRows(async () => ({ data: same, error: null }), 3))
      .rejects.toThrow('paging stopped advancing at row 3: the server ignored the range');
  });
});
