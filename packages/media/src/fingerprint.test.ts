import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fillPendingFingerprints, readUpload, type PendingAsset } from './fingerprint';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
async function* chunks(b: Uint8Array, size: number) {
  for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
}
const file = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256);

describe('readUpload', () => {
  it('gives the whole file’s SHA-256 and size and its first 64 bytes, whatever the chunk sizes', async () => {
    const f = file(10_000);
    for (const size of [1, 7, 64, 65, 4096, 20_000]) {
      const r = await readUpload(chunks(f, size), 1_000_000);
      expect(r).toEqual({ start: f.subarray(0, 64), sha256: sha(f), bytes: 10_000 });
    }
  });
  it('handles files shorter than the start, and empty ones', async () => {
    expect(await readUpload(chunks(file(10), 3), 100)).toEqual({ start: file(10), sha256: sha(file(10)), bytes: 10 });
    expect((await readUpload(chunks(new Uint8Array(0), 1), 100)).bytes).toBe(0);
  });
  it('stops reading once the file is past the limit', async () => {
    let read = 0;
    async function* endless() { for (;;) { read += 1000; yield new Uint8Array(1000); } }
    const r = await readUpload(endless(), 5000);
    expect(r.bytes).toBeGreaterThan(5000);
    expect(read).toBe(6000);
  });
  it('takes strings and Buffers too', async () => {
    async function* mixed() { yield 'ab'; yield Buffer.from('cd'); yield new Uint8Array([101]); }
    expect((await readUpload(mixed(), 100)).sha256).toBe(sha(Buffer.from('abcde')));
  });
});

describe('fillPendingFingerprints', () => {
  const files = new Map<string, Uint8Array>([['a', file(100)], ['b', file(200)], ['c', file(300)], ['d', file(50)]]);
  const setup = (rows: PendingAsset[], opts: { raceOn?: string } = {}) => {
    const saved = new Map<string, string>();
    const left = new Map(rows.map((r) => [r.id, r]));
    return {
      saved,
      deps: {
        async pending(after: string | null, limit: number) {
          return [...left.values()].sort((x, y) => x.id.localeCompare(y.id)).filter((r) => after === null || r.id > after).slice(0, limit);
        },
        async read(key: string) {
          const f = files.get(key);
          if (!f) throw new Error('not found');
          return chunks(f, 33);
        },
        async save(id: string, s: string) {
          if (id === opts.raceOn) return false;
          saved.set(id, s);
          left.delete(id);
          return true;
        },
      },
    };
  };

  it('fills every pending row with its file’s SHA-256, across batches', async () => {
    const rows = ['a', 'b', 'c', 'd'].map((k, i) => ({ id: `id${i}`, r2_key: k, bytes: files.get(k)!.length }));
    const { deps, saved } = setup(rows);
    expect(await fillPendingFingerprints(deps, { maxBytes: 1000, batch: 3 })).toEqual({ filled: 4, skipped: [] });
    expect(saved.get('id2')).toBe(sha(files.get('c')!));
  });

  it('leaves rows it can’t prove (missing file, wrong size, too big, changed meanwhile) and says why', async () => {
    const rows = [
      { id: 'id1', r2_key: 'gone', bytes: 10 },
      { id: 'id2', r2_key: 'b', bytes: 999 },
      { id: 'id3', r2_key: 'c', bytes: 300 },
      { id: 'id4', r2_key: 'd', bytes: 50 },
      { id: 'id5', r2_key: 'a', bytes: null },
    ];
    const { deps, saved } = setup(rows, { raceOn: 'id4' });
    const r = await fillPendingFingerprints(deps, { maxBytes: 250, batch: 2 });
    expect(r.filled).toBe(1);
    expect([...saved.keys()]).toEqual(['id5']);
    expect(r.skipped.map((s) => s.id)).toEqual(['id1', 'id2', 'id3', 'id4']);
    expect(r.skipped[1]!.why).toContain('row says 999');
    expect(r.skipped[2]!.why).toContain('bigger than');
  });
});
