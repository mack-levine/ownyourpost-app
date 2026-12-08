import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { z } from 'zod';

// ---------- Keys ----------

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SPEC_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const KEY_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

const id = (v: string, what: string) => {
  if (!ID_RE.test(v)) throw new Error(`invalid ${what}`);
  return v;
};

/** Strips paths and anything outside [A-Za-z0-9_-] from the stem; lowercases the extension. */
export function sanitizeFilename(name: string, maxLen = 100): string {
  const base = (name.split(/[\\/]/).pop() ?? '').normalize('NFKD').replace(/\p{M}/gu, '');
  const dot = base.lastIndexOf('.');
  const ext = (dot > 0 ? base.slice(dot + 1) : '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10);
  const stem = (dot > 0 ? base.slice(0, dot) : base)
    .replace(/[^A-Za-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen - ext.length - 1) || 'file';
  return ext ? `${stem}.${ext}` : stem;
}

export const originalKey = (workspaceId: string, assetId: string, filename: string) =>
  `ws/${id(workspaceId, 'workspaceId')}/originals/${id(assetId, 'assetId')}/${sanitizeFilename(filename)}`;

export function renditionKey(workspaceId: string, assetId: string, specKey: string, ext: string) {
  if (!SPEC_RE.test(specKey) || !/^[a-z0-9]{1,5}$/.test(ext)) throw new Error('invalid spec key or extension');
  return `ws/${id(workspaceId, 'workspaceId')}/renditions/${id(assetId, 'assetId')}/${specKey}.${ext}`;
}

/** Cover candidates live next to the renditions: .../renditions/<assetId>/cover-<percent>.jpg */
export const coverKey = (workspaceId: string, assetId: string, percent: number) =>
  renditionKey(workspaceId, assetId, `cover-${Math.round(percent)}`, 'jpg');

function assertKey(key: string) {
  if (!KEY_RE.test(key) || key.split('/').some((s) => s === '.' || s === '..')) throw new Error('invalid object key');
}

// ---------- Interface ----------

export type Body = Uint8Array | Readable;
export interface PutOptions { contentType?: string; contentLength?: number }
export interface ObjectHead { size: number; contentType?: string; etag?: string }
export interface PresignOptions {
  expiresInSec?: number;
  /** presignGet only: the browser saves the file under this name instead of showing it. */
  downloadAs?: string;
}
export interface UploadedPart { partNumber: number; etag: string }

/** Signed URLs never live longer than this. */
export const MAX_PRESIGN_SEC = 600;
export const clampExpiry = (s?: number) => Math.min(MAX_PRESIGN_SEC, Math.max(1, Math.floor(s ?? 300)));

export interface ObjectStore {
  put(key: string, body: Body, opts?: PutOptions): Promise<void>;
  get(key: string): Promise<Readable>;
  head(key: string): Promise<ObjectHead | null>;
  delete(key: string): Promise<void>;
  presignGet(key: string, opts?: PresignOptions): Promise<string>;
  presignPut(key: string, opts?: PresignOptions & { contentType?: string }): Promise<string>;
  createMultipartUpload(key: string, opts?: { contentType?: string }): Promise<string>;
  presignUploadPart(key: string, uploadId: string, partNumber: number, opts?: PresignOptions): Promise<string>;
  completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<void>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}

export async function putFile(store: ObjectStore, key: string, path: string, contentType?: string) {
  const { size } = await stat(path);
  await store.put(key, createReadStream(path), { contentType, contentLength: size });
}

export async function getToFile(store: ObjectStore, key: string, path: string) {
  await mkdir(dirname(path), { recursive: true });
  await pipeline(await store.get(key), createWriteStream(path));
}

const partNo = (n: number) => {
  if (!Number.isInteger(n) || n < 1 || n > 10_000) throw new Error('part number must be 1..10000');
  return n;
};

// ---------- R2 ----------

export interface R2Config { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string }

const r2Env = z.object({
  R2_ACCOUNT_ID: z.string().regex(/^[A-Za-z0-9-]+$/),
  R2_ACCESS_KEY_ID: z.string().min(1),
  R2_SECRET_ACCESS_KEY: z.string().min(1),
  R2_BUCKET: z.string().min(1),
});

export class R2ObjectStore implements ObjectStore {
  readonly client: S3Client;
  readonly bucket: string;

  constructor(cfg: R2Config) {
    this.bucket = cfg.bucket;
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      // Keep checksum headers out of presigned URLs so plain browser PUTs to R2 work.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  /** Reads R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET. Error names missing vars, never values. */
  static fromEnv(env: Record<string, string | undefined> = process.env): R2ObjectStore {
    const p = r2Env.safeParse(env);
    if (!p.success) throw new Error(`R2 config invalid or missing: ${p.error.issues.map((i) => i.path.join('.')).join(', ')}`);
    const e = p.data;
    return new R2ObjectStore({ accountId: e.R2_ACCOUNT_ID, accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY, bucket: e.R2_BUCKET });
  }

  private loc(key: string) {
    assertKey(key);
    return { Bucket: this.bucket, Key: key };
  }

  async put(key: string, body: Body, opts: PutOptions = {}) {
    if (body instanceof Readable && opts.contentLength === undefined) throw new Error('contentLength is required for stream bodies');
    await this.client.send(new PutObjectCommand({ ...this.loc(key), Body: body, ContentType: opts.contentType, ContentLength: opts.contentLength }));
  }

  async get(key: string) {
    const r = await this.client.send(new GetObjectCommand(this.loc(key)));
    if (!r.Body) throw new Error('empty object body');
    return r.Body as Readable;
  }

  async head(key: string): Promise<ObjectHead | null> {
    try {
      const r = await this.client.send(new HeadObjectCommand(this.loc(key)));
      return { size: r.ContentLength ?? 0, contentType: r.ContentType, etag: r.ETag };
    } catch (e) {
      if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand(this.loc(key)));
  }

  presignGet(key: string, opts: PresignOptions = {}) {
    const disposition = opts.downloadAs ? `attachment; filename="${sanitizeFilename(opts.downloadAs)}"` : undefined;
    return getSignedUrl(this.client, new GetObjectCommand({ ...this.loc(key), ResponseContentDisposition: disposition }), { expiresIn: clampExpiry(opts.expiresInSec) });
  }

  presignPut(key: string, opts: PresignOptions & { contentType?: string } = {}) {
    return getSignedUrl(this.client, new PutObjectCommand({ ...this.loc(key), ContentType: opts.contentType }), { expiresIn: clampExpiry(opts.expiresInSec) });
  }

  async createMultipartUpload(key: string, opts: { contentType?: string } = {}) {
    const r = await this.client.send(new CreateMultipartUploadCommand({ ...this.loc(key), ContentType: opts.contentType }));
    if (!r.UploadId) throw new Error('no UploadId returned');
    return r.UploadId;
  }

  presignUploadPart(key: string, uploadId: string, partNumber: number, opts: PresignOptions = {}) {
    return getSignedUrl(
      this.client,
      new UploadPartCommand({ ...this.loc(key), UploadId: uploadId, PartNumber: partNo(partNumber) }),
      { expiresIn: clampExpiry(opts.expiresInSec) },
    );
  }

  async completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]) {
    const Parts = [...parts].sort((a, b) => a.partNumber - b.partNumber).map((p) => ({ PartNumber: partNo(p.partNumber), ETag: p.etag }));
    await this.client.send(new CompleteMultipartUploadCommand({ ...this.loc(key), UploadId: uploadId, MultipartUpload: { Parts } }));
  }

  async abortMultipartUpload(key: string, uploadId: string) {
    await this.client.send(new AbortMultipartUploadCommand({ ...this.loc(key), UploadId: uploadId }));
  }
}

// ---------- Supabase Storage ----------

/** The slice of supabase-js's `storage.from(bucket)` this store uses, so tests can pass a fake. */
export interface SupabaseBucket {
  upload(path: string, body: Uint8Array | Blob, opts: { contentType?: string; upsert: boolean }): Promise<{ error: { message: string } | null }>;
  info(path: string): Promise<{ data: { size?: number; contentType?: string; etag?: string } | null; error: { message: string; status?: number; statusCode?: string } | null }>;
  remove(paths: string[]): Promise<{ error: { message: string } | null }>;
  createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
  createSignedUploadUrl(path: string): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
}

const must = <T>(r: { data?: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error || r.data == null) throw new Error(`storage ${what} failed: ${r.error?.message ?? 'no data'}`);
  return r.data;
};

/**
 * Supabase Storage (free plan: 1 GB, 50 MB per file). Files go up in one PUT to a signed upload link, so
 * there is no multipart: the upload limits keep every file under the multipart threshold. Signed upload
 * links last 2 hours (Supabase's fixed value), longer than MAX_PRESIGN_SEC.
 */
export class SupabaseObjectStore implements ObjectStore {
  constructor(private readonly bucket: SupabaseBucket, private readonly fetchImpl: typeof fetch = fetch) {}

  async put(key: string, body: Body, opts: PutOptions = {}) {
    assertKey(key);
    const bytes = body instanceof Readable ? new Uint8Array(Buffer.concat(await body.toArray())) : body;
    must({ data: true, ...(await this.bucket.upload(key, bytes, { contentType: opts.contentType, upsert: true })) }, 'upload');
  }

  async get(key: string) {
    const res = await this.fetchImpl(await this.presignGet(key, { expiresInSec: 60 }));
    if (!res.ok || !res.body) throw new Error(`storage read failed: HTTP ${res.status}`);
    return Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
  }

  async head(key: string): Promise<ObjectHead | null> {
    assertKey(key);
    const r = await this.bucket.info(key);
    if (r.error) {
      if (r.error.status === 404 || r.error.statusCode === '404' || /not found/i.test(r.error.message)) return null;
      throw new Error(`storage info failed: ${r.error.message}`);
    }
    return r.data ? { size: r.data.size ?? 0, contentType: r.data.contentType, etag: r.data.etag } : null;
  }

  async delete(key: string) {
    assertKey(key);
    must({ data: true, ...(await this.bucket.remove([key])) }, 'remove');
  }

  async presignGet(key: string, opts: PresignOptions = {}) {
    assertKey(key);
    const download = opts.downloadAs ? sanitizeFilename(opts.downloadAs) : undefined;
    return must(await this.bucket.createSignedUrl(key, clampExpiry(opts.expiresInSec), download ? { download } : undefined), 'sign').signedUrl;
  }

  async presignPut(key: string) {
    assertKey(key);
    return must(await this.bucket.createSignedUploadUrl(key), 'sign upload').signedUrl;
  }

  createMultipartUpload(): Promise<string> { return Promise.reject(new Error('Supabase Storage uploads are single PUTs')); }
  presignUploadPart(): Promise<string> { return Promise.reject(new Error('Supabase Storage uploads are single PUTs')); }
  completeMultipartUpload(): Promise<void> { return Promise.reject(new Error('Supabase Storage uploads are single PUTs')); }
  abortMultipartUpload(): Promise<void> { return Promise.reject(new Error('Supabase Storage uploads are single PUTs')); }
}

// ---------- Local (tests and dev) ----------

const md5 = (b: Uint8Array) => `"${createHash('md5').update(b).digest('hex')}"`;

/** Files under `root`. Presign methods return file:// placeholders that nothing serves. */
export class LocalObjectStore implements ObjectStore {
  constructor(readonly root: string) {}

  private obj(key: string) {
    assertKey(key);
    return join(this.root, 'objects', ...key.split('/'));
  }
  private meta(key: string) {
    return join(this.root, 'meta', ...key.split('/')) + '.json';
  }
  private upload(uploadId: string) {
    if (!/^[0-9a-f-]{36}$/.test(uploadId)) throw new Error('invalid uploadId');
    return join(this.root, 'multipart', uploadId);
  }
  private placeholder(path: string, params: Record<string, string | number>, expiresInSec?: number) {
    const q = new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), expires: String(Math.floor(Date.now() / 1000) + clampExpiry(expiresInSec)) });
    return `${pathToFileURL(path).href}?${q}`;
  }

  async put(key: string, body: Body, opts: PutOptions = {}) {
    const p = this.obj(key);
    await mkdir(dirname(p), { recursive: true });
    if (body instanceof Readable) await pipeline(body, createWriteStream(p));
    else await writeFile(p, body);
    await mkdir(dirname(this.meta(key)), { recursive: true });
    await writeFile(this.meta(key), JSON.stringify({ contentType: opts.contentType }));
  }

  async get(key: string) {
    const p = this.obj(key);
    await stat(p); // throws ENOENT when missing
    return createReadStream(p);
  }

  async head(key: string): Promise<ObjectHead | null> {
    const s = await stat(this.obj(key)).catch(() => null);
    if (!s) return null;
    const m = JSON.parse(await readFile(this.meta(key), 'utf8').catch(() => '{}')) as { contentType?: string };
    return { size: s.size, contentType: m.contentType, etag: `"${s.size}-${Math.floor(s.mtimeMs)}"` };
  }

  async delete(key: string) {
    await rm(this.obj(key), { force: true });
    await rm(this.meta(key), { force: true });
  }

  async presignGet(key: string, opts: PresignOptions = {}) {
    return this.placeholder(this.obj(key), { method: 'GET' }, opts.expiresInSec);
  }

  async presignPut(key: string, opts: PresignOptions & { contentType?: string } = {}) {
    return this.placeholder(this.obj(key), { method: 'PUT' }, opts.expiresInSec);
  }

  async createMultipartUpload(key: string, opts: { contentType?: string } = {}) {
    assertKey(key);
    const uploadId = randomUUID();
    await mkdir(this.upload(uploadId), { recursive: true });
    await writeFile(join(this.upload(uploadId), 'upload.json'), JSON.stringify({ key, contentType: opts.contentType }));
    return uploadId;
  }

  async presignUploadPart(key: string, uploadId: string, partNumber: number, opts: PresignOptions = {}) {
    await this.info(key, uploadId);
    return this.placeholder(join(this.upload(uploadId), String(partNo(partNumber))), { method: 'PUT', partNumber }, opts.expiresInSec);
  }

  /** Local stand-in for the client PUT to a presigned part URL. Returns the part ETag. */
  async uploadPart(key: string, uploadId: string, partNumber: number, body: Uint8Array) {
    await this.info(key, uploadId);
    const etag = md5(body);
    await writeFile(join(this.upload(uploadId), String(partNo(partNumber))), body);
    await writeFile(join(this.upload(uploadId), `${partNumber}.etag`), etag);
    return etag;
  }

  async completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]) {
    const info = await this.info(key, uploadId);
    const dir = this.upload(uploadId);
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    for (const p of sorted) {
      const etag = await readFile(join(dir, `${partNo(p.partNumber)}.etag`), 'utf8').catch(() => null);
      if (etag !== p.etag) throw new Error(`part ${p.partNumber} missing or ETag mismatch`);
    }
    const out = this.obj(key);
    await mkdir(dirname(out), { recursive: true });
    const ws = createWriteStream(out);
    for (const p of sorted) await pipeline(createReadStream(join(dir, String(p.partNumber))), ws, { end: false });
    ws.end();
    await finished(ws);
    await mkdir(dirname(this.meta(key)), { recursive: true });
    await writeFile(this.meta(key), JSON.stringify({ contentType: info.contentType }));
    await rm(dir, { recursive: true, force: true });
  }

  async abortMultipartUpload(key: string, uploadId: string) {
    await this.info(key, uploadId);
    await rm(this.upload(uploadId), { recursive: true, force: true });
  }

  private async info(key: string, uploadId: string) {
    const raw = await readFile(join(this.upload(uploadId), 'upload.json'), 'utf8').catch(() => null);
    const info = raw ? (JSON.parse(raw) as { key: string; contentType?: string }) : null;
    if (!info || info.key !== key) throw new Error('unknown multipart upload');
    return info;
  }
}
