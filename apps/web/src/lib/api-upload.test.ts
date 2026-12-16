// start_upload, finish_upload and add_video_from_url on the posting MCP server (lib/api-upload.ts, migration 0066),
// run against the real migrations in PGlite with an in-memory store. No network.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { asService, createTestDb, type TestDb } from '../../../../packages/db/src/testing.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiDeps, Rpc } from './api-v1';
import type { UploadDeps } from './api-upload';
import { handlePostsMcp } from './posts-mcp';
import { signTicket, type UploadTicket } from './upload-ticket';

const OWNER = randomUUID();
const newKey = () => `sst_${randomBytes(32).toString('base64url')}`;
const WRITE = newKey();
const READ = newKey();
const SECRET = 'test-upload-secret';
let db: TestDb;
let zip: string;
let ig: string;
let x: string;

const rpc: Rpc = async (fn, args) => {
  const names = Object.keys(args);
  const values = names.map((n) => {
    const v = args[n];
    return Array.isArray(v) && v.every((s) => typeof s === 'string') ? v : v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
  });
  try {
    const rows = await asService(db, async (tx) => (await tx.query<{ v: unknown }>(
      `select ${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as v`, values)).rows);
    return { data: rows[0]?.v ?? null, error: null };
  } catch (e) {
    return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code ?? '' } };
  }
};
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);

// The fake store: a presigned link names its key; PUT is a Map set.
const stored = new Map<string, Uint8Array>();
const links = new Map<string, string>();
const put = (url: string, bytes: Uint8Array) => { stored.set(links.get(url)!, bytes); };
const fetched: string[] = [];
let videoAt: Record<string, Uint8Array | null> = {};
const uploads: UploadDeps = {
  presignPut: async (key) => { const url = `https://store.example.test/put/${randomUUID()}`; links.set(url, key); return url; },
  head: async (key) => (stored.has(key) ? { size: stored.get(key)!.length } : null),
  read: async (key) => (async function* () { const b = stored.get(key)!; for (let i = 0; i < b.length; i += 7) yield b.subarray(i, i + 7); })(),
  delete: async (key) => { stored.delete(key); },
  secret: SECRET,
  fetchVideo: async (url) => { fetched.push(url); const b = videoAt[url]; return b ? { bytes: b } : null; },
};
const deps: ApiDeps = {
  rpc,
  store: { put: async (k, b) => { stored.set(k, b); }, delete: async (k) => { stored.delete(k); } },
};

const mp4 = (size: number) => {
  const b = Buffer.alloc(size);
  b.writeUInt32BE(24, 0);
  b.write('ftypisom', 4, 'latin1');
  b.write('isomavc1', 16, 'latin1');
  for (let i = 24; i < size; i++) b[i] = i % 251;
  return b;
};
const png = (w: number, h: number) => {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const call = async (key: string, name: string, args: Record<string, unknown> = {}, using: ApiDeps = deps) => {
  const res = await handlePostsMcp(new Request('https://app.example.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } }),
  }), using, uploads);
  if (res.status !== 200) return { isError: true, structuredContent: { status: res.status } as Record<string, unknown> };
  return (await res.json() as { result: { isError: boolean; structuredContent: Record<string, unknown> } }).result;
};
const code = (r: { structuredContent: Record<string, unknown> }) => (r.structuredContent as { error?: { code: string } }).error?.code;
const start = async (args: Record<string, unknown>, key = WRITE) => {
  const r = await call(key, 'start_upload', { accountId: ig, ...args });
  return { r, up: (r.structuredContent as { upload?: { ticket: string; url: string; mediaId: string } }).upload };
};
const mediaCount = async () => Number((await svc<{ n: number }>(`select count(*)::int as n from media_assets`))[0]!.n);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  zip = (await svc<{ v: string }>(`select create_workspace($1, null, 'Founder Co', 'Corner Cookie Co', 'America/New_York', null) as v`, [OWNER]))[0]!.v;
  ig = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'instagram', 'cornercookieco') as v`, [OWNER, zip]))[0]!.v;
  x = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'x', 'cornercookieco') as v`, [OWNER, zip]))[0]!.v;
  for (const [key, scope] of [[WRITE, 'read_write'], [READ, 'read']] as const) {
    await svc(`select api_key_create($1::uuid, $2::uuid, 'Test tool', $3, $4, $5)`, [OWNER, zip, scope, createHash('sha256').update(key).digest('hex'), key.slice(0, 12)]);
  }
});
afterAll(async () => db.close());
beforeEach(async () => { await svc(`delete from api_key_usage`); });

describe('start_upload and finish_upload', () => {
  it('uploads a video from disk in three steps, and create_post can use it as a draft', async () => {
    const file = mp4(5000);
    const { up } = await start({ filename: 'reel.mp4', mime: 'video/mp4', bytes: file.length });
    expect(up).toBeDefined();
    expect((await call(WRITE, 'finish_upload', { ticket: up!.ticket })).structuredContent).toMatchObject({ error: { code: 'upload_missing' } });
    put(up!.url, file);
    const done = await call(WRITE, 'finish_upload', { ticket: up!.ticket, altText: ' A map filling in ', width: 1080, height: 1920, durationMs: 14000 });
    expect(done).toMatchObject({ isError: false, structuredContent: { media: { id: up!.mediaId, mime: 'video/mp4', bytes: 5000, width: 1080, height: 1920, durationMs: 14000, altText: 'A map filling in' } } });
    const [row] = await svc<{ mime: string; duration_ms: number; checksum_sha256: string; alt_text: string; workspace_id: string }>(
      `select mime, duration_ms, checksum_sha256, alt_text, workspace_id from media_assets where id = $1`, [up!.mediaId]);
    expect(row).toEqual({ mime: 'video/mp4', duration_ms: 14000, checksum_sha256: createHash('sha256').update(file).digest('hex'), alt_text: 'A map filling in', workspace_id: zip });
    // Finishing twice is harmless, and answers with what the first call saved.
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket, altText: 'Other', width: 720, height: 1280, durationMs: 9000 }))
      .toMatchObject({ isError: false, structuredContent: { media: { id: up!.mediaId, width: 1080, height: 1920, durationMs: 14000, altText: 'A map filling in' } } });
    const made = await call(WRITE, 'create_post', { caption: 'Fourteen states', accounts: [{ id: ig }, { id: x }], media: [up!.mediaId] });
    expect(made).toMatchObject({ isError: false, structuredContent: { post: { status: 'draft' } } });
  });

  it('reads a photo\'s shape from its own header, not from the caller', async () => {
    const file = png(800, 600);
    const { up } = await start({ filename: 'map.png', mime: 'image/png', bytes: file.length });
    put(up!.url, file);
    const done = await call(WRITE, 'finish_upload', { ticket: up!.ticket, width: 5, height: 5 });
    expect(done).toMatchObject({ isError: false, structuredContent: { media: { width: 800, height: 600, durationMs: null } } });
  });

  it('refuses the wrong type, size, name, number, key or account before handing out a link', async () => {
    const before = links.size;
    expect(code((await start({ filename: 'a.webm', mime: 'video/webm', bytes: 10 })).r)).toBe('upload_type');
    expect(code((await start({ filename: 'a.mp4', mime: 'video/mp4', bytes: 52_428_801 })).r)).toBe('upload_too_big');
    expect(code((await start({ filename: 'a.png', mime: 'image/png', bytes: 4_000_001 })).r)).toBe('photo_too_big');
    expect(code((await start({ filename: 'a.mov', mime: 'video/mp4', bytes: 100 })).r)).toBe('extension_mismatch');
    expect(code((await start({ filename: 'a.mp4', mime: 'video/mp4', bytes: 1.5 })).r)).toBe('bad_arguments');
    expect(code((await start({ filename: 'a.mp4', mime: 'video/mp4', bytes: 100 }, READ)).r)).toBe('read_only');
    expect(code((await start({ filename: 'a.mp4', mime: 'video/mp4', bytes: 100, accountId: randomUUID() })).r)).toBe('unknown_account');
    expect(links.size).toBe(before);
  });

  it('removes a file of the wrong size or the wrong type and records nothing', async () => {
    const count = await mediaCount();
    const short = await start({ filename: 'a.mp4', mime: 'video/mp4', bytes: 3000 });
    put(short.up!.url, mp4(2000));
    expect(code(await call(WRITE, 'finish_upload', { ticket: short.up!.ticket }))).toBe('upload_incomplete');
    expect([...stored.keys()].some((k) => k.includes(short.up!.mediaId))).toBe(false);
    const fake = png(10, 10);
    const wrong = await start({ filename: 'b.mp4', mime: 'video/mp4', bytes: fake.length });
    put(wrong.up!.url, fake);
    expect(code(await call(WRITE, 'finish_upload', { ticket: wrong.up!.ticket }))).toBe('upload_wrong_type');
    expect([...stored.keys()].some((k) => k.includes(wrong.up!.mediaId))).toBe(false);
    expect(await mediaCount()).toBe(count);
  });

  it('refuses a forged, expired, tampered or junk ticket, a bad length and a NUL in alt text', async () => {
    const { up } = await start({ filename: 'c.mp4', mime: 'video/mp4', bytes: 200 });
    put(up!.url, mp4(200));
    const t: UploadTicket = { workspaceId: zip, userId: OWNER, assetId: randomUUID(), key: `ws/${zip}/originals/x/c.mp4`, mime: 'video/mp4', kind: 'video', bytes: 200, method: 'single', exp: Math.floor(Date.now() / 1000) + 600 };
    const keyId = (await svc<{ id: string }>(`select id from api_keys where key_sha256 = $1`, [createHash('sha256').update(WRITE).digest('hex')]))[0]!.id;
    const expired = signTicket({ ...t, userId: `api:${keyId}`, exp: Math.floor(Date.now() / 1000) - 1 }, SECRET);
    const tampered = `${up!.ticket.slice(0, -2)}AA`;
    for (const ticket of [signTicket(t, SECRET), expired, tampered, 'junk', signTicket({ ...t, userId: `api:${keyId}` }, 'other-secret')]) {
      expect(code(await call(WRITE, 'finish_upload', { ticket }))).toBe('upload_expired');
    }
    expect(code(await call(WRITE, 'finish_upload', { ticket: up!.ticket, durationMs: 0 }))).toBe('bad_duration');
    expect(code(await call(WRITE, 'finish_upload', { ticket: up!.ticket, altText: 'a\u0000b' }))).toBe('alt_bad_characters');
  });
});

describe('never removes a saved file', () => {
  it('a repeat after the file changed answers with the saved row and leaves storage alone; a revoked key keeps the file', async () => {
    const file = mp4(400);
    const { up } = await start({ filename: 'd.mp4', mime: 'video/mp4', bytes: file.length });
    put(up!.url, file);
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket })).toMatchObject({ isError: false, structuredContent: { media: { bytes: 400 } } });
    const changed = mp4(900);
    put(up!.url, changed);
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket })).toMatchObject({ isError: false, structuredContent: { media: { id: up!.mediaId, bytes: 400 } } });
    expect([...stored.entries()].find(([k]) => k.includes(up!.mediaId))?.[1]).toBe(changed);

    const revoked: ApiDeps = { ...deps, rpc: async (fn, args) => (fn === 'api_add_upload' ? { data: null, error: { message: 'unknown_key', code: 'P0001' } } : rpc(fn, args)) };
    const next = await start({ filename: 'e.mp4', mime: 'video/mp4', bytes: 300 });
    put(next.up!.url, mp4(300));
    expect(await call(WRITE, 'finish_upload', { ticket: next.up!.ticket }, revoked)).toMatchObject({ structuredContent: { status: 401 } });
    expect([...stored.keys()].some((k) => k.includes(next.up!.mediaId))).toBe(true);
  });
});

describe('a failed lookup removes nothing', () => {
  it('returns the lookup error before checking or removing a file an earlier call saved', async () => {
    const { up } = await start({ filename: 'f.mp4', mime: 'video/mp4', bytes: 500 });
    put(up!.url, mp4(500));
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket })).toMatchObject({ isError: false });
    const changed = mp4(800);
    put(up!.url, changed);
    const failing = (message: string): ApiDeps => ({ ...deps, rpc: async (fn, args) => (fn === 'api_media_info' ? { data: null, error: { message, code: '08006' } } : rpc(fn, args)) });
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket }, failing('connection lost'))).toMatchObject({ structuredContent: { status: 500 } });
    expect(await call(WRITE, 'finish_upload', { ticket: up!.ticket }, failing('unknown_key'))).toMatchObject({ structuredContent: { status: 401 } });
    expect([...stored.entries()].find(([k]) => k.includes(up!.mediaId))?.[1]).toBe(changed);
    expect((await svc('select 1 from media_assets where id = $1', [up!.mediaId])).length).toBe(1);
  });
});

describe('add_video_from_url', () => {
  it('copies a video for a writer, and refuses photos, missing files, plain http and read keys', async () => {
    videoAt = { 'https://cdn.example.test/reel.mp4': mp4(3000), 'https://cdn.example.test/photo.png': png(10, 10), 'https://cdn.example.test/none.mp4': null };
    const ok = await call(WRITE, 'add_video_from_url', { url: 'https://cdn.example.test/reel.mp4', accountId: ig, durationMs: 14000 });
    expect(ok).toMatchObject({ isError: false, structuredContent: { media: { mime: 'video/mp4', bytes: 3000, durationMs: 14000 } } });
    const id = (ok.structuredContent as { media: { id: string } }).media.id;
    expect(stored.has(`ws/${zip}/originals/${id}/api.mp4`)).toBe(true);
    expect(code(await call(WRITE, 'add_video_from_url', { url: 'https://cdn.example.test/photo.png', accountId: ig }))).toBe('upload_wrong_type');
    expect(code(await call(WRITE, 'add_video_from_url', { url: 'https://cdn.example.test/none.mp4', accountId: ig }))).toBe('video_not_fetched');
    fetched.length = 0;
    expect(code(await call(WRITE, 'add_video_from_url', { url: 'http://cdn.example.test/reel.mp4', accountId: ig }))).toBe('bad_arguments');
    expect(code(await call(READ, 'add_video_from_url', { url: 'https://cdn.example.test/reel.mp4', accountId: ig }))).toBe('read_only');
    expect(fetched).toEqual([]);
  });
});
