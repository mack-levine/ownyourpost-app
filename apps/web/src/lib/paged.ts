/** The most rows one database read returns (the API's cap); a full page means there may be more. */
export const PAGE_ROWS = 1000;

/**
 * Reads page after page until a short page or `limit` rows. `page(from, to)` reads rows from..to (inclusive) in an
 * order that is unique, so no row is skipped or read twice. `cutShort` is true when rows were left unread.
 */
export async function readPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  limit: number,
): Promise<{ rows: T[]; error: boolean; cutShort: boolean }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    // Ask for one row past the limit, so a business with exactly `limit` rows isn't called cut short.
    const to = Math.min(from + PAGE_ROWS, limit + 1) - 1;
    const { data, error } = await page(from, to);
    if (error) return { rows, error: true, cutShort: false };
    const got = data ?? [];
    rows.push(...got);
    if (rows.length > limit) return { rows: rows.slice(0, limit), error: false, cutShort: true };
    if (got.length < to - from + 1) return { rows, error: false, cutShort: false };
  }
}
