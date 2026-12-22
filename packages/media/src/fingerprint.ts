import { createHash } from 'node:crypto';

/** What one full read of an uploaded file gives: its first bytes (for the type check), its SHA-256 and its size. */
export interface UploadRead { start: Uint8Array; sha256: string; bytes: number }

/**
 * Reads an uploaded file once, start to end: keeps the first `startBytes` (64 is plenty to tell the type) and works
 * out its SHA-256, the fingerprint saved on the media row. Stops early, with `bytes` past `maxBytes`, when the file is
 * bigger than it should be, so a wrong size can't make the server read without end.
 */
export async function readUpload(stream: AsyncIterable<Buffer | Uint8Array | string>, maxBytes: number, startBytes = 64): Promise<UploadRead> {
  const hash = createHash('sha256');
  const head: Buffer[] = [];
  let kept = 0;
  let bytes = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    bytes += b.length;
    if (bytes > maxBytes) break;
    hash.update(b);
    if (kept < startBytes) {
      head.push(b.subarray(0, startBytes - kept));
      kept += Math.min(b.length, startBytes - kept);
    }
  }
  return { start: new Uint8Array(Buffer.concat(head)), sha256: hash.digest('hex'), bytes };
}

/** A media row whose fingerprint was never worked out (uploads before 2026-12-22 saved the word "pending"). */
export interface PendingAsset { id: string; r2_key: string; bytes: number | null }

export interface FillDeps {
  /** The next rows still "pending", after the given id (in id order), at most `limit`. */
  pending(afterId: string | null, limit: number): Promise<PendingAsset[]>;
  read(key: string): Promise<AsyncIterable<Buffer | Uint8Array | string>>;
  /** Saves the fingerprint only if the row still says "pending"; true when it did. */
  save(id: string, sha256: string): Promise<boolean>;
}

export interface FillReport { filled: number; skipped: { id: string; why: string }[] }

/**
 * Works out and saves the fingerprint of every media row still marked "pending". A file that can't be read, or whose
 * size doesn't match the row, is left as it is and reported; nothing is ever deleted.
 */
export async function fillPendingFingerprints(deps: FillDeps, opts: { maxBytes: number; batch?: number }): Promise<FillReport> {
  const report: FillReport = { filled: 0, skipped: [] };
  const batch = opts.batch ?? 50;
  for (let after: string | null = null; ;) {
    const rows = await deps.pending(after, batch);
    for (const r of rows) {
      try {
        const got = await readUpload(await deps.read(r.r2_key), opts.maxBytes);
        if (got.bytes > opts.maxBytes) report.skipped.push({ id: r.id, why: `bigger than ${opts.maxBytes} bytes` });
        else if (r.bytes !== null && got.bytes !== r.bytes) report.skipped.push({ id: r.id, why: `file is ${got.bytes} bytes, row says ${r.bytes}` });
        else if (await deps.save(r.id, got.sha256)) report.filled += 1;
        else report.skipped.push({ id: r.id, why: 'changed while reading' });
      } catch (e) {
        report.skipped.push({ id: r.id, why: `could not read: ${(e as Error).message}` });
      }
    }
    if (rows.length < batch) return report;
    after = rows[rows.length - 1]!.id;
  }
}

/** The two storage calls `readStored` needs. */
export interface StoredFiles {
  get(key: string): Promise<AsyncIterable<Buffer | Uint8Array | string>>;
  delete(key: string): Promise<void>;
}

/**
 * Reads an uploaded file that just landed in storage (see readUpload). If storage fails partway, the file is removed so
 * it isn't left behind unrecorded (a retry makes a new upload), unless `recorded()` says a media row already holds it:
 * then another completion of the same upload saved it, and it stays. Returns null after a failed read.
 */
export async function readStored(store: StoredFiles, key: string, maxBytes: number, recorded: () => Promise<boolean>): Promise<UploadRead | null> {
  try {
    return await readUpload(await store.get(key), maxBytes);
  } catch {
    const keep = await recorded().catch(() => true);   // can't tell: keep the file rather than risk a saved one
    if (!keep) await store.delete(key).catch(() => undefined);
    return null;
  }
}
