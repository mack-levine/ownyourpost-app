import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { coverKey, getToFile, LocalObjectStore, MAX_PRESIGN_SEC, originalKey, R2ObjectStore, renditionKey, SupabaseObjectStore, type SupabaseBucket } from './storage';
import { tempDir } from './test-fixtures';

let dir: string;
let store: LocalObjectStore;
beforeAll(async () => {
  dir = await tempDir();
  store = new LocalObjectStore(join(dir, 'store'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('keys', () => {
  it('builds workspace-scoped keys', () => {
    expect(originalKey('w1', 'a1', 'My Clip!.MOV')).toBe('ws/w1/originals/a1/My-Clip.mov');
    expect(renditionKey('w1', 'a1', 'tiktok.video.9x16', 'mp4')).toBe('ws/w1/renditions/a1/tiktok.video.9x16.mp4');
    expect(coverKey('w1', 'a1', 50)).toBe('ws/w1/renditions/a1/cover-50.jpg');
    expect(() => originalKey('../w', 'a1', 'x.jpg')).toThrow();
    expect(() => renditionKey('w1', 'a1', '../x', 'mp4')).toThrow();
  });
});

describe('LocalObjectStore', () => {
  it('round trips put, head, get and delete', async () => {
    const key = 'ws/w1/originals/a1/hello.txt';
    await store.put(key, new TextEncoder().encode('hello'), { contentType: 'text/plain' });
    expect(await store.head(key)).toMatchObject({ size: 5, contentType: 'text/plain' });
    expect(await text(await store.get(key))).toBe('hello');
    await store.put(key, Readable.from([Buffer.from('streamed')]), { contentType: 'text/plain' });
    await getToFile(store, key, join(dir, 'out', 'copy.txt'));
    expect(await readFile(join(dir, 'out', 'copy.txt'), 'utf8')).toBe('streamed');
    await store.delete(key);
    expect(await store.head(key)).toBeNull();
    await expect(store.get(key)).rejects.toThrow();
  });

  it('rejects path traversal', async () => {
    await expect(store.put('ws/../../escape', new Uint8Array([1]))).rejects.toThrow('invalid object key');
  });

  it('completes a multipart upload in part order', async () => {
    const key = 'ws/w1/originals/a2/big.bin';
    const id = await store.createMultipartUpload(key, { contentType: 'video/mp4' });
    expect(await store.presignUploadPart(key, id, 1)).toMatch(/^file:\/\/.*partNumber=1/);
    const e2 = await store.uploadPart(key, id, 2, Buffer.from('world'));
    const e1 = await store.uploadPart(key, id, 1, Buffer.from('hello '));
    await expect(store.completeMultipartUpload(key, id, [{ partNumber: 1, etag: '"bad"' }])).rejects.toThrow('ETag');
    await store.completeMultipartUpload(key, id, [{ partNumber: 2, etag: e2 }, { partNumber: 1, etag: e1 }]);
    expect(await text(await store.get(key))).toBe('hello world');
    expect(await store.head(key)).toMatchObject({ size: 11, contentType: 'video/mp4' });
  });

  it('aborts a multipart upload', async () => {
    const key = 'ws/w1/originals/a3/x.bin';
    const id = await store.createMultipartUpload(key);
    await store.abortMultipartUpload(key, id);
    await expect(store.uploadPart(key, id, 1, Buffer.from('x'))).rejects.toThrow('unknown multipart upload');
  });

  it('caps placeholder expiry at 10 minutes', async () => {
    const url = new URL(await store.presignGet('ws/w1/originals/a1/x.jpg', { expiresInSec: 86_400 }));
    expect(url.protocol).toBe('file:');
    expect(Number(url.searchParams.get('expires')) - Date.now() / 1000).toBeLessThanOrEqual(MAX_PRESIGN_SEC + 1);
  });
});

describe('R2ObjectStore (offline)', () => {
  // Placeholder values only; signing happens locally and nothing is sent.
  const env = { R2_ACCOUNT_ID: 'acct123', R2_ACCESS_KEY_ID: 'placeholder-id', R2_SECRET_ACCESS_KEY: 'placeholder-secret', R2_BUCKET: 'media' };

  it('names missing env vars without echoing values', () => {
    expect(() => R2ObjectStore.fromEnv({ R2_ACCOUNT_ID: 'acct123' })).toThrow(/R2_ACCESS_KEY_ID.*R2_SECRET_ACCESS_KEY.*R2_BUCKET/);
  });

  it('presigns against the account endpoint with expiry of 10 minutes or less', async () => {
    const r2 = R2ObjectStore.fromEnv(env);
    const get = new URL(await r2.presignGet('ws/w1/renditions/a1/x.video.mp4', { expiresInSec: 3_600 }));
    expect(get.host).toMatch(/^(media\.)?acct123\.r2\.cloudflarestorage\.com$/);
    expect(Number(get.searchParams.get('X-Amz-Expires'))).toBe(600);
    const part = new URL(await r2.presignUploadPart('ws/w1/originals/a1/big.mp4', 'upload-1', 3, { expiresInSec: 120 }));
    expect(part.searchParams.get('partNumber')).toBe('3');
    expect(part.searchParams.get('uploadId')).toBe('upload-1');
    expect(Number(part.searchParams.get('X-Amz-Expires'))).toBe(120);
    expect(part.searchParams.has('x-amz-checksum-crc32')).toBe(false);
  });
});

describe('SupabaseObjectStore (fake bucket)', () => {
  const files = new Map<string, { body: Uint8Array; contentType?: string }>();
  const calls: { sign?: [string, number, unknown] } = {};
  const bucket: SupabaseBucket = {
    upload: async (path, body, opts) => {
      files.set(path, { body: body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer()), contentType: opts.contentType });
      return { error: null };
    },
    info: async (path) => {
      const f = files.get(path);
      return f ? { data: { size: f.body.length, contentType: f.contentType }, error: null } : { data: null, error: { message: 'Object not found', status: 404 } };
    },
    remove: async (paths) => {
      paths.forEach((p) => files.delete(p));
      return { error: null };
    },
    createSignedUrl: async (path, expiresIn, opts) => {
      calls.sign = [path, expiresIn, opts];
      return { data: { signedUrl: `https://storage.test/sign/${path}` }, error: null };
    },
    createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://storage.test/upload/${path}?token=t` }, error: null }),
  };
  const fakeFetch = (async (url: string) => {
    const f = files.get(String(url).replace('https://storage.test/sign/', ''));
    return f ? new Response(f.body) : new Response('missing', { status: 400 });
  }) as typeof fetch;
  const s = new SupabaseObjectStore(bucket, fakeFetch);
  const key = 'ws/w1/originals/a1/photo.jpg';

  it('round trips put, head, get and delete', async () => {
    await s.put(key, new TextEncoder().encode('jpeg bytes'), { contentType: 'image/jpeg' });
    expect(await s.head(key)).toMatchObject({ size: 10, contentType: 'image/jpeg' });
    expect(await text(await s.get(key))).toBe('jpeg bytes');
    await s.put(key, Readable.from([Buffer.from('streamed')]));
    expect(await s.head(key)).toMatchObject({ size: 8 });
    await s.delete(key);
    expect(await s.head(key)).toBeNull();
  });

  it('signs reads with a capped lifetime and a clean download name, and refuses bad keys and multipart', async () => {
    expect(await s.presignGet(key, { expiresInSec: 99_999, downloadAs: '../My Photo!.JPG' })).toBe(`https://storage.test/sign/${key}`);
    expect(calls.sign).toEqual([key, MAX_PRESIGN_SEC, { download: 'My-Photo.jpg' }]);
    expect(await s.presignPut(key)).toBe(`https://storage.test/upload/${key}?token=t`);
    await expect(s.presignGet('../etc/passwd')).rejects.toThrow(/invalid object key/);
    await expect(s.createMultipartUpload()).rejects.toThrow(/single PUTs/);
  });
});
