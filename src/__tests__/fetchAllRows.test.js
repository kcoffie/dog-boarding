/**
 * Every row of a query, page by page, keyed by id (#314). Supabase is the boundary: the fake answers
 * `order('id').gt('id', after).limit(n)` the way PostgREST does, cut at the server's max-rows
 * (1,000 on production). Rows are synthetic; ids are zero-padded so text order is id order.
 * @requirements REQ-036
 */
import { describe, it, expect } from 'vitest';
import { fetchAllRows, PAGE_SIZE } from '../lib/fetchAllRows.js';

const id = (n) => `b${String(n).padStart(5, '0')}`;
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: id(i + 1), arrival: '2099-06-15' }));

/** A table as the server pages it: ids after `after`, in id order, at most min(limit, maxRows). Records each ask. */
function table(all, maxRows = 1000) {
  const asked = [];
  const page = async (after, limit) => {
    asked.push([after, limit]);
    const next = all.filter((r) => after === null || r.id > after);
    return { data: next.slice(0, Math.min(limit, maxRows)), error: null };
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
    expect(got[0].id).toBe('b00001');
    expect(got[2344].id).toBe('b02345');
  });

  it('asks for 1,000 at a time after the last id seen, until a page is empty', async () => {
    const { page, asked } = table(rows(2345));
    await fetchAllRows(page);
    expect(asked).toEqual([[null, 1000], ['b01000', 1000], ['b02000', 1000], ['b02345', 1000]]);
  });

  it('a server that answers 300 at a time still gives all 750 rows', async () => {
    const { page, asked } = table(rows(750), 300);
    const got = await fetchAllRows(page);
    expect(got.length).toBe(750);
    expect(asked.map(([after]) => after)).toEqual([null, 'b00300', 'b00600', 'b00750']);
  });

  it('an empty table is one ask and no rows', async () => {
    const { page, asked } = table([]);
    expect(await fetchAllRows(page)).toEqual([]);
    expect(asked.length).toBe(1);
  });

  it('a page with no data (null) ends the list like an empty one', async () => {
    let calls = 0;
    const got = await fetchAllRows(async () => (calls++ === 0 ? { data: rows(2), error: null } : { data: null, error: null }));
    expect(got.map((r) => r.id)).toEqual(['b00001', 'b00002']);
  });

  it('an error on the second page is thrown, not a short list', async () => {
    const failure = { message: 'canceling statement due to statement timeout' };
    const { page } = table(rows(1500));
    const failing = (after, limit) => (after === null ? page(after, limit) : Promise.resolve({ data: null, error: failure }));
    await expect(fetchAllRows(failing)).rejects.toBe(failure);
  });

  it('a row the sync edits between two pages is returned exactly once', async () => {
    // The sync moves b00003's arrival between the first and the second ask (pages of 2)
    const all = rows(5);
    let asks = 0;
    const page = async (after, limit) => {
      if (asks++ === 1) all[2].arrival = '2099-01-01';
      return { data: all.filter((r) => after === null || r.id > after).slice(0, limit), error: null };
    };
    const got = await fetchAllRows(page, 2);
    expect(got.map((r) => r.id)).toEqual(['b00001', 'b00002', 'b00003', 'b00004', 'b00005']);
  });

  it('a row repeated on the next page is kept once, the first copy', async () => {
    const answers = [[{ id: 'b1', v: 'first' }], [{ id: 'b1', v: 'second' }, { id: 'b2', v: 'x' }], []];
    let i = 0;
    const got = await fetchAllRows(async () => ({ data: answers[i++], error: null }), 1);
    expect(got.map((r) => [r.id, r.v])).toEqual([['b1', 'first'], ['b2', 'x']]);
  });

  it('a server that ignores the key stops with an error instead of looping forever', async () => {
    const same = rows(3);
    await expect(fetchAllRows(async () => ({ data: same, error: null }), 3))
      .rejects.toThrow('paging stopped advancing after id b00003: the server ignored the key');
  });
});
