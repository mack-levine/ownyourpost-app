// The public API's handlers and the webhook sender, run against the real migrations in PGlite: the HTTP side
// (keys, status codes, wording, post types) and the database rules together. No real platform, no network.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { asService, createTestDb, type TestDb } from '../../../../packages/db/src/testing.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cancelPost, createPost, getPost, listAccounts, listPosts, planTargets, uploadMedia, type ApiDeps, type Rpc } from './api-v1';
import { handlePostsMcp, POSTS_TOOLS } from './posts-mcp';
import { open, seal } from './token-box';
import { deliverDue, secretBinding } from './webhook-delivery';
import { AUTO_VIDEO } from './video-post-type';
import { verifySignature } from './webhook-sign';

const OWNER = randomUUID();
const OTHER = randomUUID();
const newKey = () => `sst_${randomBytes(32).toString('base64url')}`;
const WRITE = newKey();
const READ = newKey();
const BUSY = newKey();
let db: TestDb;
let zip: string;
let x: string;
let otherX: string;

// Calls a database function the way supabase-js does: named arguments, an error message and code on failure.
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
const stored = new Map<string, Uint8Array>();
const deps: ApiDeps = {
  rpc,
  store: { put: async (k, b) => { stored.set(k, b); }, delete: async (k) => { stored.delete(k); } },
};
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
const req = (path: string, key: string | null, init: RequestInit = {}) => new Request(`https://app.example.test/api/v1${path}`, {
  ...init, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
});
const post = (key: string, body: unknown) => createPost(req('/posts', key, { method: 'POST', body: JSON.stringify(body) }), deps);
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const png = (w: number, h: number) => {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${OTHER}', 'other@example.test')`);
  zip = (await svc<{ v: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as v`, [OWNER]))[0]!.v;
  const other = (await svc<{ v: string }>(`select create_workspace($1, null, 'Other Co', 'Other', 'America/New_York', null) as v`, [OTHER]))[0]!.v;
  x = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as v`, [OWNER, zip]))[0]!.v;
  otherX = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'x', 'otherbiz') as v`, [OTHER, other]))[0]!.v;
  for (const [key, scope] of [[WRITE, 'read_write'], [READ, 'read'], [BUSY, 'read']] as const) {
    await svc(`select api_key_create($1::uuid, $2::uuid, 'Test tool', $3, $4, $5)`, [OWNER, zip, scope, createHash('sha256').update(key).digest('hex'), key.slice(0, 12)]);
  }
});
afterAll(async () => db.close());

describe('keys at the door', () => {
  it('refuses a missing, malformed or unknown key with 401 and a JSON error', async () => {
    for (const key of [null, 'sst_short', newKey()]) {
      const res = await listAccounts(req('/accounts', key), deps);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'unknown_key' } });
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('a read key reads but cannot write', async () => {
    const res = await listAccounts(req('/accounts', READ), deps);
    expect(res.status).toBe(200);
    const body = await res.json() as { accounts: { id: string }[] };
    expect(body.accounts.map((a) => a.id)).toEqual([x]);
    const refused = await post(READ, { caption: 'Hi', accounts: [{ id: x }] });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: 'read_only' } });
  });

  it('answers 429 with Retry-After once a key is over its limit', async () => {
    const keyId = (await svc<{ id: string }>(`select id from api_keys where key_sha256 = $1`, [createHash('sha256').update(BUSY).digest('hex')]))[0]!.id;
    await svc(`insert into api_key_usage (key_id, minute, requests) values ($1::uuid, date_trunc('minute', engine_now()), 120)`, [keyId]);
    const res = await listAccounts(req('/accounts', BUSY), deps);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});

describe('posts', () => {
  it('makes a post with a time that waits for approval, and returns it', async () => {
    const res = await post(WRITE, { caption: 'December boxes ship Friday.', scheduledAt: inHours(48), accounts: [{ id: x }] });
    expect(res.status).toBe(201);
    const { post: made } = await res.json() as { post: { id: string; status: string; accounts: { accountId: string; status: string }[] } };
    expect(made).toMatchObject({ status: 'pending_approval', accounts: [{ accountId: x, status: 'pending_approval' }] });
    const got = await getPost(req(`/posts/${made.id}`, READ), deps, made.id);
    expect(got.status).toBe(200);
  });

  it('makes a draft when there is no time', async () => {
    const res = await post(WRITE, { caption: 'Someday', scheduledAt: null, accounts: [{ id: x }] });
    expect(((await res.json()) as { post: { status: string } }).post.status).toBe('draft');
  });

  it('checks captions against the platform the way the composer does', async () => {
    const res = await post(WRITE, { caption: 'a'.repeat(400), accounts: [{ id: x }] });
    expect(res.status).toBe(422);
    const body = await res.json() as { error: { code: string; problems: string[] } };
    expect(body.error.code).toBe('invalid_post');
    expect(body.error.problems.length).toBeGreaterThan(0);
  });

  it('checks the length with tagged people as their handles on each platform', async () => {
    await svc(`select save_person($1, $2, null, 'J', $3)`, [OWNER, zip, JSON.stringify({ x: 'a_really_long_h' })]);
    const caption = `${'a'.repeat(265)} @[J]`;
    const res = await post(WRITE, { caption, accounts: [{ id: x }] });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_post');
    expect((await post(WRITE, { caption: `${'a'.repeat(200)} @[J]`, accounts: [{ id: x }] })).status).toBe(201);
  });

  it('refuses bad input with a clear code', async () => {
    expect((await post(WRITE, { caption: 'Hi', scheduledAt: '2026-12-05 09:00', accounts: [{ id: x }] })).status).toBe(400);
    expect((await post(WRITE, { caption: 'Hi', scheduledAt: '2026-12-05T09:00:00', accounts: [{ id: x }] })).status).toBe(400);
    expect((await post(WRITE, { caption: 'Hi', scheduledAt: '2020-01-01T09:00:00Z', accounts: [{ id: x }] })).status).toBe(422);
    expect((await post(WRITE, { caption: '', accounts: [{ id: x }] })).status).toBe(422);
    expect((await post(WRITE, { caption: 'Hi', accounts: [] })).status).toBe(422);
    const theirs = await post(WRITE, { caption: 'Hi', accounts: [{ id: otherX }] });
    expect(theirs.status).toBe(422);
    expect(await theirs.json()).toMatchObject({ error: { code: 'unknown_account' } });
    const bad = await createPost(req('/posts', WRITE, { method: 'POST', body: 'not json' }), deps);
    expect(bad.status).toBe(400);
    expect((await post(WRITE, { caption: 'Hi', accounts: [{ id: x }], media: 'one-id' })).status).toBe(400);
    expect((await post(WRITE, { caption: 'Hi', accounts: [{ id: x }], media: null })).status).toBe(400);
    const huge = await post(WRITE, { caption: 'Hi', accounts: [{ id: x }], padding: 'a'.repeat(300 * 1024) });
    expect(huge.status).toBe(413);
  });

  it('takes ids in capitals as well', async () => {
    const res = await post(WRITE, { caption: 'Capitals', accounts: [{ id: x.toUpperCase() }] });
    expect(res.status).toBe(201);
    const { post: made } = await res.json() as { post: { id: string } };
    expect((await getPost(req('/posts/x', READ), deps, made.id.toUpperCase())).status).toBe(200);
  });

  it('lists posts in a window and refuses a bad one', async () => {
    const res = await listPosts(req('/posts', READ), deps);
    expect(res.status).toBe(200);
    const body = await res.json() as { posts: { caption: string }[]; truncated: boolean };
    expect(body.posts.map((p) => p.caption)).toContain('December boxes ship Friday.');
    expect((await listPosts(req('/posts?from=yesterday', READ), deps)).status).toBe(400);
    expect((await listPosts(req(`/posts?from=${inHours(0)}&to=${inHours(24 * 100)}`, READ), deps)).status).toBe(400);
  });

  it('gives 404 for a post that is not this business’s', async () => {
    expect((await getPost(req('/posts/x', READ), deps, 'nope')).status).toBe(404);
    expect((await getPost(req('/posts/x', READ), deps, randomUUID())).status).toBe(404);
  });

  it('cancels what is waiting, once', async () => {
    const made = (await (await post(WRITE, { caption: 'Cancel me', scheduledAt: inHours(72), accounts: [{ id: x }] })).json()) as { post: { id: string } };
    const res = await cancelPost(req(`/posts/${made.post.id}/cancel`, WRITE, { method: 'POST' }), deps, made.post.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ cancelled: 1, post: { status: 'cancelled' } });
    const again = await cancelPost(req(`/posts/${made.post.id}/cancel`, WRITE, { method: 'POST' }), deps, made.post.id);
    expect(again.status).toBe(409);
  });
});

describe('post types', () => {
  const acct = (platform: string) => ({ id: platform, platform, handle: 'h', postedBy: 'by_hand' });
  const photo = { id: 'p1', mime: 'image/jpeg', width: 1000, height: 1500, bytes: 200_000, durationMs: null };
  const plan = (platform: string, media: typeof photo[]) => planTargets([acct(platform)], media, () => 'Short words.', null);

  it('picks each platform’s own kind of post, as the composer does', () => {
    expect(plan('x', []).postTypes.get('x')).toBe('text');
    expect(plan('google_business', []).postTypes.get('google_business')).toBe('local_post');
    expect(plan('google_business', [photo]).postTypes.get('google_business')).toBe('local_post');
    expect(plan('pinterest', [photo]).postTypes.get('pinterest')).toBe('pin');
    expect(plan('x', [photo]).postTypes.get('x')).toBe('feed_image');
    expect(plan('instagram', []).problems).toEqual(['instagram h: needs a photo or a video.']);
  });

  it('lets an automatic YouTube video through; its choices wait for a person’s approval', () => {
    const clip = { id: 'v1', mime: 'video/mp4', width: 1920, height: 1080, bytes: 5_000_000, durationMs: 30_000 };
    const r = planTargets([{ id: 'yt', platform: 'youtube', handle: 'h', postedBy: 'sentstamp' }], [clip], () => 'Kiln day', null);
    expect(r).toEqual({ postTypes: new Map([['yt', 'video']]), problems: [] });
  });

  it('gives automatic X and Pinterest videos the types their migrations store', () => {
    const clip = { id: 'v1', mime: 'video/mp4', width: 1280, height: 720, bytes: 5_000_000, durationMs: 30_000 };
    const r = planTargets(['x', 'pinterest'].map((p) => ({ id: p, platform: p, handle: 'h', postedBy: 'sentstamp' })), [clip], () => 'Kiln day', null);
    expect(r.postTypes).toEqual(new Map([['x', 'video'], ['pinterest', 'pin']]));
  });

  it('takes one upright video for every platform Own Your Post posts video to by itself, as the composer does', () => {
    const clip = { id: 'v1', mime: 'video/mp4', width: 1080, height: 1920, bytes: 3_295_207, durationMs: 25_900 };
    const r = planTargets([...AUTO_VIDEO].map((p) => ({ id: p, platform: p, handle: 'h', postedBy: 'sentstamp' })), [clip], () => 'Kiln day', null);
    expect(r.problems).toEqual([]);
    expect([...r.postTypes.keys()]).toEqual([...AUTO_VIDEO]);
    expect(r.postTypes.get('threads')).toBe('video');
    expect(r.postTypes.get('bluesky')).toBe('video');
  });

  it('still refuses an automatic video where Own Your Post can’t publish one', () => {
    const clip = { id: 'v1', mime: 'video/mp4', width: 1080, height: 1920, bytes: 3_295_207, durationMs: 25_900 };
    const r = planTargets([{ id: 'tt', platform: 'tiktok', handle: 'h', postedBy: 'sentstamp' }], [clip], () => 'Kiln day', null);
    expect(r.problems).toEqual(["tiktok h: can't take this video in one post."]);
  });
});

describe('media', () => {
  beforeEach(() => svc(`delete from api_key_usage`)); // many uploads in one minute would hit the write limit
  const upload = (body: BodyInit, key = WRITE, headers: Record<string, string> = {}) =>
    uploadMedia(req('/media?alt=A%20box%20of%20letters', key, { method: 'POST', body, headers: { 'content-type': 'image/png', ...headers } }), deps);

  it('stores a PNG under the business’s folder and lets a post use it', async () => {
    const res = await upload(png(800, 1000));
    expect(res.status).toBe(201);
    const { media } = await res.json() as { media: { id: string; mime: string; width: number; altText: string } };
    expect(media).toMatchObject({ mime: 'image/png', width: 800, altText: 'A box of letters' });
    expect([...stored.keys()]).toEqual([`ws/${zip}/originals/${media.id}/api.png`]);
    const made = await post(WRITE, { caption: 'With a photo', accounts: [{ id: x }], media: [media.id] });
    expect(made.status).toBe(201);
    const types = await svc<{ post_type: string }>(`select post_type from post_targets where post_id = $1::uuid`, [((await made.json()) as { post: { id: string } }).post.id]);
    expect(types).toEqual([{ post_type: 'feed_image' }]);
  });

  it('saves one video post for automatic Threads and Bluesky accounts, waiting for approval', async () => {
    const auto = await Promise.all(['threads', 'bluesky'].map(async (p) => (await svc<{ id: string }>(
      `insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, publish_mode, token_ref)
       values ($1::uuid, $2::platform, $3, 'pinehill', 'personal', 'auto', 'account_secrets:x') returning id`, [zip, p, `${p}-video`]))[0]!.id));
    const clip = (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, duration_ms, bytes, source)
       values ($1::uuid, 'ws/clip.mp4', 'pending', 'video/mp4', 1080, 1920, 25900, 3295207, 'upload') returning id`, [zip]))[0]!.id;
    try {
      const made = await post(WRITE, { caption: 'Kiln day', scheduledAt: inHours(48), accounts: auto.map((id) => ({ id })), media: [clip] });
      const body = await made.json() as { post: { id: string; status: string } };
      expect(made.status, JSON.stringify(body)).toBe(201);
      expect(body.post.status).toBe('pending_approval');
      const rows = await svc(`select post_type, status::text from post_targets where post_id = $1::uuid`, [body.post.id]);
      expect(rows).toEqual([{ post_type: 'video', status: 'pending_approval' }, { post_type: 'video', status: 'pending_approval' }]);
    } finally {
      await svc(`update social_accounts set removed_at = engine_now() where id = any($1::uuid[])`, [auto]);
    }
  });

  it('refuses something that is not a JPEG or PNG, and anything over 4,000,000 bytes', async () => {
    expect((await upload(Buffer.from('GIF89a, not really'))).status).toBe(415);
    expect((await upload(png(10, 10), WRITE, { 'content-length': '4000001' })).status).toBe(413);
    expect((await upload(png(10, 10), READ)).status).toBe(403);
  });

  it('when the answer is lost, tries again with the same id: either way the photo is saved once and the file kept', async () => {
    stored.clear();
    const lostAfterSave: ApiDeps = { ...deps, rpc: async (fn, args) => {
      const r = await rpc(fn, args);
      return fn === 'api_add_media' && lostOnce() ? { data: null, error: { message: 'connection reset' } } : r;
    } };
    let lost = 0;
    const lostOnce = () => lost++ === 0;
    const saved = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), lostAfterSave);
    expect(saved.status).toBe(201);
    expect(stored.size).toBe(1);
    const id = ((await saved.json()) as { media: { id: string } }).media.id;
    expect(await svc(`select count(*)::int as n from media_assets where id = $1::uuid`, [id])).toEqual([{ n: 1 }]);

    stored.clear();
    let first = true;
    const lostBeforeSave: ApiDeps = { ...deps, rpc: async (fn, args) => {
      if (fn === 'api_add_media' && first) { first = false; return { data: null, error: { message: 'connection reset' } }; }
      return rpc(fn, args);
    } };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), lostBeforeSave);
    expect(res.status).toBe(201);
    expect(stored.size).toBe(1);
  });

  it('keeps the file when the first try was lost and the second is refused, since the first may have saved it', async () => {
    stored.clear();
    let tries = 0;
    const revokedBetween: ApiDeps = { ...deps, rpc: async (fn, args) => {
      if (fn !== 'api_add_media') return rpc(fn, args);
      tries++;
      if (tries === 1) { await rpc(fn, args); return { data: null, error: { message: 'connection reset' } }; }
      return { data: null, error: { message: 'unknown_key' } };
    } };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), revokedBetween);
    expect(res.status).toBe(401);
    expect(stored.size).toBe(1);
  });

  it('refuses alt text with a control character before storing anything', async () => {
    stored.clear();
    const res = await uploadMedia(req('/media?alt=A%00box', WRITE, { method: 'POST', body: png(10, 10) }), deps);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: 'alt_bad_characters' } });
    expect(stored.size).toBe(0);
    const ok = await uploadMedia(req('/media?alt=Line%20one%0ALine%20two', WRITE, { method: 'POST', body: png(10, 10) }), deps);
    expect(ok.status).toBe(201);
    expect((await uploadMedia(req('/media?alt=A%C2%9BB', WRITE, { method: 'POST', body: png(10, 10) }), deps)).status).toBe(422); // C1 control
  });

  it('keeps the file after a connection error from the database, even one with a code, and tries again', async () => {
    stored.clear();
    let tries = 0;
    const dropped: ApiDeps = { ...deps, rpc: async (fn, args) => {
      if (fn !== 'api_add_media') return rpc(fn, args);
      tries++;
      return { data: null, error: { message: 'connection lost', code: tries === 1 ? '08006' : 'PGRST000' } };
    } };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), dropped);
    expect(tries).toBe(2);
    expect(res.status).toBe(500);
    expect(stored.size).toBe(1);
  });

  it('takes the file back out after any error the database raised to the first try', async () => {
    stored.clear();
    const raised: ApiDeps = { ...deps, rpc: async (fn, args) =>
      fn === 'api_add_media' ? { data: null, error: { message: 'value too long for type', code: '22001' } } : rpc(fn, args) };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), raised);
    expect(res.status).toBe(500);
    expect(stored.size).toBe(0);
  });

  it('keeps the file when the database cannot be reached at all', async () => {
    stored.clear();
    const down: ApiDeps = { ...deps, rpc: async (fn, args) =>
      fn === 'api_add_media' ? { data: null, error: { message: 'connection reset' } } : rpc(fn, args) };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), down);
    expect(res.status).toBe(500);
    expect(stored.size).toBe(1);
  });

  it('refuses a PNG claiming sides too big to be real, before storing anything', async () => {
    stored.clear();
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(0x80000000, 10) }), deps);
    expect(res.status).toBe(415);
    expect(stored.size).toBe(0);
  });

  it('answers in JSON when storage fails', async () => {
    const deleted: string[] = [];
    const broken: ApiDeps = { ...deps, store: { put: async () => { throw new Error('bucket down'); }, delete: async (k) => { deleted.push(k); } } };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), broken);
    expect(res.status).toBe(502);
    expect(deleted).toHaveLength(1); // whatever part was written goes, since nothing points at it
    expect(await res.json()).toMatchObject({ error: { code: 'storage_failed' } });
  });

  it('takes the stored file back out when the database refuses it', async () => {
    stored.clear();
    const failing: ApiDeps = { ...deps, rpc: async (fn, args) => fn === 'api_add_media' ? { data: null, error: { message: 'photo_too_big' } } : rpc(fn, args) };
    const res = await uploadMedia(req('/media', WRITE, { method: 'POST', body: png(10, 10) }), failing);
    expect(res.status).toBe(413);
    expect(stored.size).toBe(0);
  });
});

describe('webhook sending', () => {
  const tokenKey = randomBytes(32);
  const secret = 'whsec_test-only-secret';
  const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
  let answer: number | Error = 204;
  let refuseBeforeLookup: Error | null = null;
  const sender = () => ({
    rpc,
    openSecret: (sealed: string, endpointId: string) => open(tokenKey, sealed, secretBinding(endpointId)),
    post: async (url: URL, body: string, headers: Record<string, string>, beforeSend: () => Promise<boolean>) => {
      if (refuseBeforeLookup) throw refuseBeforeLookup;
      if (!(await beforeSend())) throw Object.assign(new Error('Not sent.'), { name: 'SendCancelled' });
      sent.push({ url: url.toString(), body, headers });
      if (answer instanceof Error) throw answer;
      return { status: answer };
    },
  });
  let hook: string;

  beforeAll(async () => {
    hook = randomUUID();
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/in', array['post.needs_approval'], $4)`,
      [OWNER, zip, hook, seal(tokenKey, secret, secretBinding(hook))]);
    await svc(`delete from webhook_deliveries`);
    await svc(`delete from api_key_usage`); // the upload tests above used this minute's writes
  });

  it('signs each delivery so a receiver can check it, and records it as delivered', async () => {
    await post(WRITE, { caption: 'Tell my webhook', scheduledAt: inHours(30), accounts: [{ id: x }] });
    expect(await deliverDue(sender())).toEqual({ sent: 1, failed: 0 });
    const [d] = sent;
    expect(d!.url).toBe('https://hooks.example.test/in');
    expect(d!.headers['OwnYourPost-Event']).toBe('post.needs_approval');
    expect(verifySignature(secret, d!.body, d!.headers['OwnYourPost-Signature']!, Math.floor(Date.now() / 1000))).toBe(true);
    expect(JSON.parse(d!.body)).toMatchObject({ type: 'post.needs_approval', businessId: zip, data: { caption: 'Tell my webhook' } });
    expect(await svc(`select status from webhook_deliveries`)).toEqual([{ status: 'delivered' }]);
    expect(await deliverDue(sender())).toEqual({ sent: 0, failed: 0 });
  });

  it('records a refusal or a non-2xx answer as a failure to try again, without internal detail', async () => {
    await svc(`delete from webhook_deliveries`);
    await post(WRITE, { caption: 'Fails first', scheduledAt: inHours(31), accounts: [{ id: x }] });
    answer = Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:443'), { name: 'Error' });
    expect(await deliverDue(sender())).toEqual({ sent: 0, failed: 1 });
    expect(await svc(`select status, last_error from webhook_deliveries`)).toEqual([{ status: 'pending', last_error: 'Could not connect.' }]);

    await svc(`update webhook_deliveries set next_attempt_at = now()`);
    answer = Object.assign(new Error('That address is not a public page.'), { name: 'UrlRefused' });
    await deliverDue(sender());
    expect(await svc(`select last_error, attempts from webhook_deliveries`)).toEqual([{ last_error: 'That address is not a public page.', attempts: 2 }]);

    await svc(`update webhook_deliveries set next_attempt_at = now()`);
    answer = 500;
    await deliverDue(sender());
    expect(await svc(`select last_status, last_error from webhook_deliveries`)).toEqual([{ last_status: 500, last_error: 'Answered 500.' }]);
    answer = 204;
  });

  it('does not send when the secret cannot be opened', async () => {
    await svc(`delete from webhook_deliveries`);
    sent.length = 0;
    await post(WRITE, { caption: 'Wrong key', scheduledAt: inHours(32), accounts: [{ id: x }] });
    const wrong = { ...sender(), openSecret: (sealed: string, endpointId: string) => open(randomBytes(32), sealed, secretBinding(endpointId)) };
    expect(await deliverDue(wrong)).toEqual({ sent: 0, failed: 1 });
    expect(sent).toEqual([]);
  });

  it('sends nothing for a claim whose address was removed after it was claimed', async () => {
    await svc(`delete from webhook_deliveries`);
    sent.length = 0;
    await svc(`delete from api_key_usage`); // the tests above used this minute's writes
    await post(WRITE, { caption: 'Removed mid-flight', scheduledAt: inHours(33), accounts: [{ id: x }] });
    const racing = { ...sender(), rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'webhook_claim_live') await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, hook]);
      return rpc(fn, args);
    } };
    expect(await deliverDue(racing)).toEqual({ sent: 0, failed: 1 });
    expect(sent).toEqual([]);
    expect(await svc(`select status from webhook_deliveries`)).toEqual([{ status: 'gave_up' }]);
  });

  it('gives the attempt back when the check cannot be made, but counts an address that cannot be found', async () => {
    const h = randomUUID();
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/two', array['post.needs_approval'], $4)`,
      [OWNER, zip, h, seal(tokenKey, secret, secretBinding(h))]);
    hook = h;
    await svc(`delete from webhook_deliveries`);
    await svc(`delete from api_key_usage`);
    sent.length = 0;
    await post(WRITE, { caption: 'Check fails', scheduledAt: inHours(34), accounts: [{ id: x }] });
    const blind = { ...sender(), rpc: async (fn: string, args: Record<string, unknown>) =>
      fn === 'webhook_claim_live' ? { data: null, error: { message: 'connection reset' } } : rpc(fn, args) };
    expect(await deliverDue(blind)).toEqual({ sent: 0, failed: 1 });
    expect(sent).toEqual([]);
    expect(await svc(`select status, attempts, locked_until from webhook_deliveries`)).toEqual([{ status: 'pending', attempts: 0, locked_until: null }]);

    refuseBeforeLookup = Object.assign(new Error('That address could not be found.'), { name: 'UrlRefused' });
    try {
      expect(await deliverDue(sender())).toEqual({ sent: 0, failed: 1 });
    } finally {
      refuseBeforeLookup = null;
    }
    expect(await svc(`select attempts, last_error from webhook_deliveries`)).toEqual([{ attempts: 1, last_error: 'That address could not be found.' }]);
  });

  it('sends a Slack address a plain message instead of the JSON', async () => {
    await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, hook]);
    const h = randomUUID();
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.slack.com/services/T/B/x', array['post.needs_approval'], $4)`,
      [OWNER, zip, h, seal(tokenKey, secret, secretBinding(h))]);
    hook = h;
    await svc(`delete from webhook_deliveries`);
    await svc(`delete from api_key_usage`);
    sent.length = 0;
    await post(WRITE, { caption: 'Tell the channel', scheduledAt: inHours(35), accounts: [{ id: x }] });
    expect(await deliverDue(sender())).toEqual({ sent: 1, failed: 0 });
    expect(sent[0]!.url).toBe('https://hooks.slack.com/services/T/B/x');
    expect(JSON.parse(sent[0]!.body)).toEqual({ text: expect.stringContaining('A post is waiting for approval: "Tell the channel"') });
  });
});

describe('posting MCP server (/mcp)', () => {
  const mcp = (key: string | null, message: unknown) => handlePostsMcp(new Request('https://app.example.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(message),
  }), deps);
  const call = async (key: string, name: string, args: Record<string, unknown> = {}) => {
    const res = await mcp(key, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } });
    const body = await res.json() as { result: { isError: boolean; structuredContent: Record<string, unknown>; content: { text: string }[] } };
    expect(JSON.parse(body.result.content[0]!.text)).toEqual(body.result.structuredContent);
    return { status: res.status, ...body.result };
  };

  it('answers nothing, not even the tool list, without a working key', async () => {
    for (const key of [null, newKey()]) {
      for (const method of ['initialize', 'tools/list']) {
        const res = await mcp(key, { jsonrpc: '2.0', id: 1, method });
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({ id: 1, error: { message: expect.any(String) } });
      }
      expect((await mcp(key, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_accounts' } })).status).toBe(401);
    }
  });

  it('adds a photo from a web address for a writer only, and create_post can use it', async () => {
    await svc(`delete from api_key_usage`);
    const fetched: string[] = [];
    const withFetch: ApiDeps = { ...deps, fetchImage: async (url) => { fetched.push(url); return url.endsWith('/none') ? null : { bytes: png(600, 600) }; } };
    const tool = async (key: string, args: Record<string, unknown>) => {
      const res = await handlePostsMcp(new Request('https://app.example.test/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'add_photo_from_url', arguments: args } }),
      }), withFetch);
      return (await res.json() as { result: { isError: boolean; structuredContent: Record<string, unknown> } }).result;
    };
    expect(await tool(READ, { url: 'https://photos.example/a.png' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'read_only' } } });
    expect(fetched).toEqual([]); // a read-only key never makes the server download anything
    expect(await tool(WRITE, { url: 'http://photos.example/a.png' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'bad_arguments' } } });
    expect(await tool(WRITE, { url: 'https://photos.example/a.png', altText: 'a'.repeat(1001) })).toMatchObject({ isError: true });
    expect(await tool(WRITE, { url: 'https://photos.example/none' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'photo_not_fetched' } } });
    const added = await tool(WRITE, { url: 'https://photos.example/a.png', altText: 'Mugs on a shelf' });
    expect(added).toMatchObject({ isError: false, structuredContent: { media: { mime: 'image/png', width: 600, altText: 'Mugs on a shelf' } } });
    const mediaId = (added.structuredContent as { media: { id: string } }).media.id;
    expect(stored.has(`ws/${zip}/originals/${mediaId}/api.png`)).toBe(true);
    expect(await tool(WRITE, { url: 'HTTPS://photos.example/b.png' })).toMatchObject({ isError: false });
    expect((await post(WRITE, { caption: 'Open studio Saturday', accounts: [{ id: x }], media: [mediaId] })).status).toBe(201);
  });

  it('starts a session and lists six tools with the right hints', async () => {
    const init = await (await mcp(READ, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json() as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'own-your-post' } });
    for (const asked of ['2024-11-05', '2025-03-26', '1999-01-01']) {
      const odd = await (await mcp(READ, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: asked } })).json() as { result: { protocolVersion: string } };
      expect(odd.result.protocolVersion).toBe('2025-06-18');
    }
    expect((await mcp(READ, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = await (await mcp(READ, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).json() as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(['list_accounts', 'list_posts', 'get_post', 'create_post', 'cancel_post', 'add_photo_from_url', 'add_video_from_url', 'start_upload', 'finish_upload']);
    expect(list.result.tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name)).toEqual(['list_accounts', 'list_posts', 'get_post']);
    expect(POSTS_TOOLS.every((t) => !/\bAI\b/.test(t.description + t.title))).toBe(true);
  });

  it('saves a draft and a post that waits for approval, never one that goes out', async () => {
    const accounts = await call(READ, 'list_accounts');
    expect(accounts.structuredContent).toMatchObject({ accounts: [{ id: x }] });
    const draft = await call(WRITE, 'create_post', { caption: 'Drafted by an agent', accounts: [{ id: x }] });
    expect(draft).toMatchObject({ isError: false, structuredContent: { post: { status: 'draft' } } });
    const timed = await call(WRITE, 'create_post', { caption: 'Friday boxes', accounts: [{ id: x }], scheduledAt: inHours(30) });
    const made = (timed.structuredContent as { post: { id: string; status: string } }).post;
    expect(made.status).toBe('pending_approval');
    expect((await call(READ, 'get_post', { postId: made.id })).structuredContent).toMatchObject({ post: { id: made.id } });
    const window = await call(READ, 'list_posts', { from: inHours(-1), to: inHours(48) });
    expect((window.structuredContent as { posts: { id: string }[] }).posts.map((p) => p.id)).toContain(made.id);
    const cancelled = await call(WRITE, 'cancel_post', { postId: made.id });
    expect(cancelled.isError).toBe(false);
  });

  it('returns the API\'s refusals as tool errors an agent can read', async () => {
    const readOnly = await call(READ, 'create_post', { caption: 'Hi', accounts: [{ id: x }] });
    expect(readOnly).toMatchObject({ status: 200, isError: true, structuredContent: { error: { code: 'read_only', message: expect.stringMatching(/Make a read and write key/) } } });
    const tooLong = await call(WRITE, 'create_post', { caption: 'a'.repeat(400), accounts: [{ id: x }] });
    expect(tooLong).toMatchObject({ isError: true, structuredContent: { error: { code: 'invalid_post' } } });
    const theirs = await call(WRITE, 'create_post', { caption: 'Hi', accounts: [{ id: otherX }] });
    expect(theirs).toMatchObject({ isError: true, structuredContent: { error: { code: 'unknown_account' } } });
  });

  it('refuses unknown tools, unknown methods, batches and junk', async () => {
    expect(await (await mcp(READ, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'delete_everything' } })).json()).toMatchObject({ error: { code: -32602 } });
    expect(await (await mcp(READ, { jsonrpc: '2.0', id: 5, method: 'resources/list' })).json()).toMatchObject({ error: { code: -32601 } });
    expect((await mcp(READ, [{ jsonrpc: '2.0', id: 6, method: 'ping' }])).status).toBe(400);
    const junk = await handlePostsMcp(new Request('https://app.example.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${READ}` }, body: 'not json' }), deps);
    expect(junk.status).toBe(400);
    expect(await junk.json()).toMatchObject({ error: { code: -32700 } });
    expect(await (await mcp(READ, { jsonrpc: '2.0', id: 8, method: 'ping' })).json()).toEqual({ jsonrpc: '2.0', id: 8, result: {} });
  });

  it('fails closed: a database error, a foreign web page, a bad version header or a bad envelope gets nothing', async () => {
    const down: ApiDeps = { rpc: async () => ({ data: null, error: { message: 'connection refused' } }) };
    const res = await handlePostsMcp(new Request('https://app.example.test/mcp', {
      method: 'POST', headers: { authorization: `Bearer ${READ}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }), down);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty('result');
    const send = (headers: Record<string, string>, message: unknown) => handlePostsMcp(new Request('https://app.example.test/mcp', {
      method: 'POST', headers: { authorization: `Bearer ${READ}`, ...headers }, body: JSON.stringify(message),
    }), deps);
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
    expect((await send({ origin: 'https://evil.example' }, list)).status).toBe(403);
    expect((await send({ origin: 'https://app.example.test' }, list)).status).toBe(200);
    expect((await send({ 'mcp-protocol-version': '2099-01-01' }, list)).status).toBe(400);
    expect((await send({ 'mcp-protocol-version': '2025-06-18' }, list)).status).toBe(200);
    expect((await send({ 'mcp-protocol-version': '2025-11-25' }, list)).status).toBe(200);
    const anon = await handlePostsMcp(new Request('https://app.example.test/mcp', {
      method: 'POST', headers: { 'mcp-protocol-version': '2099-01-01' }, body: '{}',
    }), deps);
    expect(anon.status).toBe(401);
    expect(anon.headers.get('www-authenticate')).toBe('Bearer resource_metadata="https://app.example.test/.well-known/oauth-protected-resource/mcp"');
    expect(await anon.json()).not.toHaveProperty('result');
    expect((await send({}, { id: 1, method: 'tools/list' })).status).toBe(400);
    expect((await send({}, { jsonrpc: '2.0', id: null, method: 'tools/list' })).status).toBe(400);
    expect((await send({}, { jsonrpc: '2.0', id: 1.5, method: 'tools/list' })).status).toBe(400);
  });

  const send2 = (headers: Record<string, string>) => handlePostsMcp(new Request('https://app.example.test/mcp', {
    method: 'POST', headers: { authorization: `Bearer ${READ}`, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), deps);

  it('refuses arguments of the wrong kind instead of guessing', async () => {
    const res = await call(READ, 'list_posts', { from: 20261201 });
    expect(res).toMatchObject({ isError: true, structuredContent: { error: { code: 'bad_arguments' } } });
    expect(await call(READ, 'get_post', {})).toMatchObject({ isError: true, structuredContent: { error: { code: 'bad_arguments' } } });
    const typo = await call(WRITE, 'create_post', { caption: 'Typo', accounts: [{ id: x }], scheduleAt: inHours(5) });
    expect(typo).toMatchObject({ isError: true, structuredContent: { error: { code: 'bad_arguments' } } });
    const odd = await (await mcp(READ, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_posts', arguments: [] } })).json() as { result: { isError: boolean } };
    expect(odd.result.isError).toBe(true);
    expect((await send2({ 'mcp-protocol-version': '' })).status).toBe(400);
  });

  it('counts one tool call once against the key limit', async () => {
    const keyId = (await svc<{ id: string }>(`select id from api_keys where key_sha256 = $1`, [createHash('sha256').update(WRITE).digest('hex')]))[0]!.id;
    const used = async () => Number((await svc<{ n: number }>(`select coalesce(sum(requests), 0)::int as n from api_key_usage where key_id = $1::uuid and minute = date_trunc('minute', engine_now())`, [keyId]))[0]!.n);
    const before = await used();
    await call(WRITE, 'list_accounts');
    await call(WRITE, 'create_post', { caption: 'Counted once', accounts: [{ id: x }] });
    expect(await used() - before).toBe(2);
  });
});
describe('OAuth sign-in on /mcp (migration 0046)', () => {
  const CLIENT = 'client-claude-test';
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.c2lnbmF0dXJl';
  const STRANGER = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvdGhlciJ9.c2lnbmF0dXJl';
  const DOWN = 'eyJhbGciOiJIUzI1NiJ9.eyJkb3duIjp0cnVlfQ.c2lnbmF0dXJl';
  const seen: string[] = [];
  const oauthDeps: ApiDeps = {
    ...deps,
    verifyToken: async (t) => {
      seen.push(t);
      if (t === TOKEN) return { userId: OWNER, clientId: CLIENT };
      if (t === STRANGER) return { userId: OTHER, clientId: CLIENT };
      return t === DOWN ? 'unavailable' : null;
    },
  };
  const mcp = (token: string, message: unknown, d: ApiDeps = oauthDeps) => handlePostsMcp(new Request('https://app.example.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(message),
  }), d);
  const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
    const res = await mcp(token, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } });
    return { status: res.status, body: await res.json() as { result?: { isError: boolean; structuredContent: Record<string, unknown> }; error?: { message: string } } };
  };
  const connect = (actor: string, scope: string) => svc<{ v: string }>(
    `select api_oauth_connect($1::uuid, $2::uuid, $3, 'Claude', $4, $5) as v`,
    [actor, zip, CLIENT, scope, createHash('sha256').update(randomBytes(32)).digest('hex')]);

  it('a valid sign-in with no business connected gets 401 and where to sign in', async () => {
    const res = await mcp(TOKEN, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer resource_metadata="https://app.example.test/.well-known/oauth-protected-resource/mcp"');
    expect(await res.json()).toMatchObject({ error: { message: expect.stringMatching(/not connected/) } });
  });

  it('works for the business and access the person picked, and approving again replaces it', async () => {
    const first = (await connect(OWNER, 'read'))[0]!.v;
    expect((await tool(TOKEN, 'list_accounts')).body.result).toMatchObject({ isError: false, structuredContent: { accounts: [{ id: x }] } });
    expect((await tool(TOKEN, 'create_post', { caption: 'From Claude', accounts: [{ id: x }] })).body.result)
      .toMatchObject({ isError: true, structuredContent: { error: { code: 'read_only', message: expect.stringMatching(/revoke it .* connect it again/) } } });

    const second = (await connect(OWNER, 'read_write'))[0]!.v;
    const live = await svc<{ id: string; label: string; prefix: string }>(`select id, label, prefix from api_keys where oauth_client_id = $1 and revoked_at is null`, [CLIENT]);
    expect(live).toEqual([{ id: second, label: 'App: Claude', prefix: 'sst_app_' }]);
    expect((await svc(`select 1 from api_keys where id = $1 and revoked_at is not null`, [first])).length).toBe(1);
    const saved = await tool(TOKEN, 'create_post', { caption: 'From Claude', accounts: [{ id: x }], scheduledAt: inHours(30) });
    expect(saved.body.result).toMatchObject({ isError: false, structuredContent: { post: { status: 'pending_approval' } } });

    await svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, second]);
    expect((await mcp(TOKEN, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });

  it('only an owner or admin of the business can connect an app to it', async () => {
    await expect(connect(OTHER, 'read')).rejects.toThrow(/not_allowed/);
    expect((await mcp(STRANGER, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
  });

  it('the token hook gives only app tokens the anon role and the MCP audience', async () => {
    const run = async (claims: Record<string, unknown>) => (await svc<{ v: { claims: Record<string, unknown> } }>(
      `select oauth_app_token_hook($1::jsonb) as v`, [JSON.stringify({ user_id: OWNER, claims, authentication_method: 'oauth_provider/authorization_code' })]))[0]!.v.claims;
    expect(await run({ sub: OWNER, role: 'authenticated', aud: 'authenticated', client_id: CLIENT, email: 'owner@example.test', phone: '', user_metadata: { name: 'the owner' }, app_metadata: { provider: 'email' } }))
      .toEqual({ sub: OWNER, role: 'anon', aud: 'https://ownyourpost.io/mcp', client_id: CLIENT, email: '', phone: '', user_metadata: {}, app_metadata: {} });
    expect(await run({ sub: OWNER, role: 'authenticated', aud: 'authenticated' })).toEqual({ sub: OWNER, role: 'authenticated', aud: 'authenticated' });
  });

  it('the anon role an app token carries can reach no business data', async () => {
    // The hook relies on this: no policy for anon or everyone, so anon reads and changes nothing behind row security.
    expect(await svc(`select tablename, policyname from pg_policies where schemaname in ('public', 'storage') and roles && array['anon', 'public']::name[]`)).toEqual([]);
    expect(await svc(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'v', 'm')
      and not c.relrowsecurity and has_table_privilege('anon', c.oid, 'select, insert, update, delete')`)).toEqual([]);
  });
  it('a bad token is 401, a failed check is 500, and keys and junk never reach the token check', async () => {
    seen.length = 0;
    expect((await mcp('eyJhbGciOiJIUzI1NiJ9.eyJ4IjoxfQ.YmFk', { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await mcp(DOWN, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(500);
    expect((await mcp('not-a-token', { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(401);
    expect((await mcp(READ, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);
    expect(seen).toHaveLength(2);
    // The REST API takes keys only: no token check is wired there.
    expect((await listAccounts(req('/accounts', TOKEN), deps)).status).toBe(401);
  });

  it('one approval can cover all of a person\'s businesses, and each post goes to one of them (migration 0062)', async () => {
    await svc(`delete from api_key_usage`);
    const owl = (await svc<{ v: string }>(`select create_workspace($1, null, 'Owl Co', 'Night Owl', 'America/New_York', null) as v`, [OWNER]))[0]!.v;
    const owlX = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'x', 'nightowl') as v`, [OWNER, owl]))[0]!.v;
    const old = (await connect(OWNER, 'read_write'))[0]!.v;
    const ids = (await svc<{ v: string[] }>(`select api_oauth_connect_many($1::uuid, $2::uuid[], $3, 'Claude', 'read_write') as v`, [OWNER, [zip, owl, zip], CLIENT]))[0]!.v;
    expect(ids).toHaveLength(2);
    expect((await svc(`select 1 from api_keys where id = $1 and revoked_at is not null`, [old])).length).toBe(1);

    const listed = (await tool(TOKEN, 'list_accounts')).body.result!.structuredContent as { accounts: { id: string; business: string }[] };
    expect(listed.accounts.map((a) => [a.business, a.id])).toEqual([['Night Owl', owlX], ['Pine Hill Pottery', x]]);
    // Seeing every business never fans a post out: "On for new posts" accounts, here or in the other business, are not added.
    const owlThreads = (await svc<{ v: string }>(`select add_assisted_account($1, $2, 'threads', 'nightowl') as v`, [OWNER, owl]))[0]!.v;
    await svc(`update social_accounts set crosspost_default = true where id = any($1::uuid[])`, [[x, owlThreads]]);
    const postsBefore = (await svc<{ n: number }>(`select count(*)::int as n from posts`))[0]!.n;
    const mixed = await tool(TOKEN, 'create_post', { caption: 'Both', accounts: [{ id: x }, { id: owlX }] });
    expect(mixed.body.result).toMatchObject({ isError: true, structuredContent: { error: { code: 'mixed_businesses', message: expect.stringMatching(/Pine Hill Pottery and Night Owl|Night Owl and Pine Hill Pottery/) } } });
    const saved = await tool(TOKEN, 'create_post', { caption: 'Late show', accounts: [{ id: owlX }], scheduledAt: inHours(30) });
    expect(saved.body.result).toMatchObject({ isError: false, structuredContent: { post: { status: 'pending_approval' } } });
    const postId = (saved.body.result!.structuredContent as { post: { id: string } }).post.id;
    expect((await svc<{ n: number }>(`select count(*)::int as n from posts`))[0]!.n).toBe(postsBefore + 1); // the refused mixed post saved nothing
    expect((await svc<{ account_id: string }>(`select account_id from post_targets where post_id = $1`, [postId])).map((t) => t.account_id)).toEqual([owlX]);
    expect((await svc<{ workspace_id: string }>(`select workspace_id from posts where id = $1`, [postId]))[0]!.workspace_id).toBe(owl);
    expect((await tool(TOKEN, 'get_post', { postId })).body.result).toMatchObject({ isError: false, structuredContent: { post: { id: postId } } });
    const posts = (await tool(TOKEN, 'list_posts')).body.result!.structuredContent as { posts: { id: string }[] };
    expect(posts.posts.map((p) => p.id)).toContain(postId);

    // A photo goes into the business of the account it is for, and only that business's posts can use it.
    const photoDeps: ApiDeps = { ...oauthDeps, fetchImage: async () => ({ bytes: png(600, 600) }) };
    const photo = async (args: Record<string, unknown>) => (await (await mcp(TOKEN, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'add_photo_from_url', arguments: args } }, photoDeps)).json() as { result: { isError: boolean; structuredContent: Record<string, unknown> } }).result;
    expect(await photo({ url: 'https://photos.example/a.png' })).toMatchObject({ isError: true, structuredContent: { error: { code: 'pick_business' } } });
    expect(await photo({ url: 'https://photos.example/a.png', accountId: otherX })).toMatchObject({ isError: true, structuredContent: { error: { code: 'unknown_account' } } });
    const added = await photo({ url: 'https://photos.example/a.png', accountId: owlX });
    const mediaId = (added.structuredContent as { media: { id: string } }).media.id;
    expect(stored.has(`ws/${owl}/originals/${mediaId}/api.png`)).toBe(true);
    expect((await tool(TOKEN, 'create_post', { caption: 'Mugs', accounts: [{ id: x }], media: [mediaId] })).body.result)
      .toMatchObject({ isError: true, structuredContent: { error: { code: 'unknown_photo' } } });
    expect((await tool(TOKEN, 'create_post', { caption: 'Owls', accounts: [{ id: owlX }], media: [mediaId] })).body.result).toMatchObject({ isError: false });
    expect((await tool(TOKEN, 'cancel_post', { postId })).body.result).toMatchObject({ isError: false });

    // Every call above was counted once, against one of the two rows.
    const counted = await svc<{ key_id: string; n: number }>(`select key_id, sum(requests)::int as n from api_key_usage group by key_id`);
    expect(counted).toHaveLength(1);
    expect(counted[0]!.n).toBe(11);

    // A business joined later is not added; revoking one business's row takes only that business out.
    const otherBiz = (await svc<{ workspace_id: string }>(`select workspace_id from social_accounts where id = $1`, [otherX]))[0]!.workspace_id;
    await svc(`insert into memberships (user_id, workspace_id, role) values ($1, $2, 'admin')`, [OWNER, otherBiz]);
    const owlKey = (await svc<{ id: string }>(`select id from api_keys where id = any($1::uuid[]) and workspace_id = $2`, [ids, owl]))[0]!.id;
    await svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [OWNER, owl, owlKey]);
    const after = (await tool(TOKEN, 'list_accounts')).body.result!.structuredContent as { accounts: { id: string }[] };
    expect(after.accounts.map((a) => a.id)).toEqual([x]);
    expect((await tool(TOKEN, 'get_post', { postId })).body.result).toMatchObject({ isError: true, structuredContent: { error: { code: 'unknown_post' } } });
    await svc(`delete from memberships where user_id = $1 and workspace_id = $2`, [OWNER, otherBiz]);

    // Nothing changes when any business fails a rule.
    await expect(svc(`select api_oauth_connect_many($1::uuid, $2::uuid[], $3, 'Claude', 'read') as v`, [OWNER, [zip, otherBiz], CLIENT])).rejects.toThrow(/not_allowed/);
    expect((await svc(`select 1 from api_keys where oauth_client_id = $1 and revoked_at is null`, [CLIENT])).length).toBe(1);
  });
});
