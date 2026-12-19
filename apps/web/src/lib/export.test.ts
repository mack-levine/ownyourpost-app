import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ userClient: async () => { throw new Error('not used'); } }));
vi.mock('@/lib/media-server', () => ({ MEDIA_BUCKET: 'media' }));
// Tests here don't resolve the app's @/ paths, so point them at the real files.
vi.mock('@/lib/platforms', () => import('./platforms'));
vi.mock('@/lib/results', () => import('./results'));
vi.mock('@/lib/results-data', () => import('./results-data'));
vi.mock('@/lib/results-media', () => import('./results-media'));
vi.mock('@/lib/export-parts', () => import('./export-parts'));

type R = Record<string, unknown>;
const tables: Record<string, R[]> = {};
let reads: string[] = [];
const get = (r: R, path: string) => path.split('.').reduce<unknown>((v, k) => (v as R | null)?.[k], r);

/** A small stand-in for supabase-js: filters, multi-column order, range, and the API's 1,000-row cap per read. */
function from(table: string) {
  const filters: ((r: R) => boolean)[] = [];
  const orders: [string, boolean][] = [];
  let range: [number, number] = [0, 999];
  const b = {
    select: () => b,
    eq: (c: string, v: unknown) => { filters.push((r) => get(r, c) === v); return b; },
    in: (c: string, v: unknown[]) => { const s = new Set(v); filters.push((r) => s.has(get(r, c))); return b; },
    order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return b; },
    range: (a: number, z: number) => { range = [a, z]; return b; },
    then: (ok: (v: { data: R[]; error: null }) => unknown) => {
      reads.push(table);
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).sort((x, y) => {
        for (const [c, asc] of orders) {
          const a = String(get(x, c)), z = String(get(y, c));
          if (a !== z) return (a < z ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      return Promise.resolve({ data: rows.slice(range[0], Math.min(range[1] + 1, range[0] + 1000)), error: null }).then(ok);
    },
  };
  return b;
}
vi.mock('@/lib/supabase/admin', () => ({ adminClient: () => ({ from }) }));

const { tablePage, sentCsvPage, TABLE_PARTS } = await import('./export');
const W = 'w1';
const pad = (n: number) => String(n).padStart(6, '0');

beforeEach(() => {
  reads = [];
  for (const k of Object.keys(tables)) delete tables[k];
});

describe('tablePage', () => {
  it('walks a long child table one read per page, every row once', async () => {
    tables.posts = Array.from({ length: 400 }, (_, i) => ({ id: `p${pad(i)}`, workspace_id: W }));
    tables.post_targets = tables.posts.map((p, i) => ({ id: `t${pad(i)}`, post_id: p.id, posts: { workspace_id: W } }));
    // 2,500 numbers on the first destination, 1 on each other.
    tables.metrics_snapshots = [
      ...Array.from({ length: 2500 }, (_, i) => ({ id: pad(i), target_id: 't000000' })),
      ...tables.post_targets.slice(1).map((t, i) => ({ id: `x${pad(i)}`, target_id: t.id })),
    ];
    const part = TABLE_PARTS.find((p) => p.table === 'metrics_snapshots')!;
    const seen: unknown[] = [];
    let pages = 0;
    for (let c: string | null = '0:0'; c !== null; pages++) {
      reads = [];
      const r = await tablePage(W, part, c);
      // One read for the chunk's ids and one for its rows: no rereading of the whole business per page.
      expect(reads.length).toBeLessThanOrEqual(4);
      seen.push(...r.rows.map((x) => x.id));
      c = r.next;
    }
    expect(seen).toHaveLength(2500 + 399);
    expect(new Set(seen).size).toBe(seen.length);
    expect(pages).toBeLessThan(10);
  });

  it('pages a business table by offset and stops on a short page', async () => {
    tables.media_assets = Array.from({ length: 1000 }, (_, i) => ({ id: pad(i), workspace_id: W, created_at: pad(i) }));
    const part = TABLE_PARTS.find((p) => p.scope === 'workspace' && p.table === 'media_assets') ?? TABLE_PARTS.find((p) => p.scope === 'workspace')!;
    tables[part.table] = Array.from({ length: 1000 }, (_, i) => ({ id: pad(i), workspace_id: W, created_at: pad(i) }));
    const a = await tablePage(W, part, null);
    expect(a.rows).toHaveLength(1000);
    expect(a.next).toBe('0:1000');
    const b = await tablePage(W, part, a.next);
    expect(b.rows).toEqual([]);
    expect(b.next).toBeNull();
  });
});

describe('sentCsvPage', () => {
  it('pages the spreadsheet past 1,000 rows with one header and the newest numbers', async () => {
    tables.post_targets = Array.from({ length: 1201 }, (_, i) => ({
      id: `t${pad(i)}`, status: 'published', published_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), post_type: null, media: null, permalink: null,
      confirmation: 'read_back', overrides: null, social_accounts: { platform: 'x', handle: 'me', publish_mode: 'auto' },
      posts: { id: `p${pad(i)}`, workspace_id: W, base_caption: `post ${i}`, scheduled_at: null, campaign: null },
    }));
    tables.metrics_snapshots = [
      { id: 1, target_id: 't000005', metric: 'likes', value: 3, captured_at: '2026-01-02T00:00:00Z', source_field: 'x' },
      { id: 2, target_id: 't000005', metric: 'likes', value: 9, captured_at: '2026-01-03T00:00:00Z', source_field: 'x' },
    ];
    let text = '';
    const offsets: number[] = [];
    for (let at: number | null = 0; at !== null; ) {
      offsets.push(at);
      const r = await sentCsvPage(W, 'UTC', at);
      text += r.csv;
      at = r.next;
    }
    expect(offsets).toEqual([0, 500, 1000]);
    const lines = text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines).toHaveLength(1 + 1201);
    expect(lines.filter((l) => l.startsWith('"Posted",'))).toHaveLength(1);
    expect(text.match(/\uFEFF/g)).toHaveLength(1);
    expect(lines.find((l) => l.endsWith(',"p000005"'))).toContain(',"9",');
  });
});
