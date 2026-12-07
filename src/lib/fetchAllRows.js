/** Supabase's max-rows: the most rows one request answers. */
export const PAGE_SIZE = 1000;

/**
 * Every row of a query, page by page (#314, REQ-036).
 *
 * Supabase answers at most its max-rows setting (1,000) per request, and a query with no range is
 * cut there with no error: the app's boardings list would silently lose its oldest rows (409 rows
 * on 2026-12-06). This reads page after page until a page comes back empty.
 *
 * It moves on by the rows it actually got, not by the page size, so a server that answers fewer
 * rows than asked (a lower max-rows) still yields every row. A row seen twice (rows shifted between
 * two pages) is kept once, by id. A page that adds no new row means the server ignored the range:
 * that is an error, never an endless loop.
 *
 * @param {(from: number, to: number) => PromiseLike<{ data: object[] | null, error: object | null }>} page
 *   the query for rows from..to (inclusive), with `.range(from, to)` and an order that ends in a
 *   unique column, so pages don't overlap or skip
 * @param {number} [pageSize]
 * @returns {Promise<object[]>} every row, in the order the pages gave them
 */
export async function fetchAllRows(page, pageSize = PAGE_SIZE) {
  const byId = new Map();
  let from = 0;
  for (;;) {
    const { data, error } = await page(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) return [...byId.values()];
    const before = byId.size;
    for (const row of data) if (!byId.has(row.id)) byId.set(row.id, row);
    if (byId.size === before) throw new Error(`paging stopped advancing at row ${from}: the server ignored the range`);
    from += data.length;
  }
}
