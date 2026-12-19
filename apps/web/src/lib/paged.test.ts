import { describe, expect, it } from 'vitest';
import { PAGE_ROWS, readPages } from './paged';

/** A fake table that, like the API, never returns more than PAGE_ROWS rows per read. */
function table(n: number) {
  const all = Array.from({ length: n }, (_, i) => i);
  const calls: [number, number][] = [];
  const page = async (from: number, to: number) => {
    calls.push([from, to]);
    return { data: all.slice(from, Math.min(to + 1, from + PAGE_ROWS)), error: null };
  };
  return { page, calls };
}

describe('readPages', () => {
  it('reads past the per-read cap', async () => {
    const t = table(1001);
    const r = await readPages(t.page, 5000);
    expect(r.rows).toHaveLength(1001);
    expect(r.rows[1000]).toBe(1000);
    expect(r.cutShort).toBe(false);
    expect(t.calls).toEqual([[0, 999], [1000, 1999]]);
  });
  it('says cut short only when rows were left', async () => {
    expect((await readPages(table(2000).page, 2000)).cutShort).toBe(false);
    const r = await readPages(table(2001).page, 2000);
    expect(r.rows).toHaveLength(2000);
    expect(r.cutShort).toBe(true);
  });
  it('handles an empty table and exact pages', async () => {
    expect((await readPages(table(0).page, 5000)).rows).toEqual([]);
    expect((await readPages(table(1000).page, 5000)).rows).toHaveLength(1000);
  });
  it('reports an error', async () => {
    const r = await readPages(async () => ({ data: null, error: new Error('x') }), 10);
    expect(r.error).toBe(true);
  });
});
