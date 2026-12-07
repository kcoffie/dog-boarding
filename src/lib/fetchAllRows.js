/** Supabase's max-rows: the most rows one request answers. */
export const PAGE_SIZE = 1000;

/**
 * Every row of a query, page by page (#314, REQ-036).
 *
 * Supabase answers at most its max-rows setting (1,000) per request, and a query with no range is
 * cut there with no error: the app's boardings list would silently lose rows (409 rows on
 * 2026-12-06). This reads page after page until a page comes back empty.
 *
 * Pages are keyed by id (each page asks for ids after the last one seen), not by offset. The sync
 * edits rows while a page loads; with offsets, a row whose arrival moved could slip from a page not
 * yet read into one already read and be skipped. Keyed by id, a row that exists at both reads is
 * returned exactly once. A server that answers fewer rows than asked still yields every row. A page
 * that adds no new row means the server ignored the key: that is an error, never an endless loop.
 *
 * @param {(afterId: string | null, limit: number) => PromiseLike<{ data: object[] | null, error: object | null }>} page
 *   the query for up to `limit` rows ordered by `id`, with `id` greater than `afterId` (no filter when null)
 * @param {number} [pageSize]
 * @returns {Promise<object[]>} every row, in id order (sort them for display)
 */
export async function fetchAllRows(page, pageSize = PAGE_SIZE) {
  const byId = new Map();
  let after = null;
  for (;;) {
    const { data, error } = await page(after, pageSize);
    if (error) throw error;
    if (!data || data.length === 0) return [...byId.values()];
    const before = byId.size;
    for (const row of data) if (!byId.has(row.id)) byId.set(row.id, row);
    if (byId.size === before) throw new Error(`paging stopped advancing after id ${after}: the server ignored the key`);
    after = data[data.length - 1].id;
  }
}
