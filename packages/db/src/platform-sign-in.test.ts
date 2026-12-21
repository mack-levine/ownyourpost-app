// Migrations 0014 and 0038: Own Your Post's own app credentials for platform sign-ins, who may set them,
// connect_account for Threads, Instagram and Facebook Pages, and what each automatic account may carry.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OPERATOR = randomUUID();
const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let threads: string;
let facebook: string;
let instagram: string;
let linkedin: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const setApp = (actor: string, provider = 'threads', appId = '1234567890', ciphertext = 'v1.sealed-secret') =>
  svc(`select set_platform_app($1::uuid, $2, $3, $4)`, [actor, provider, appId, ciphertext]);
const app = async (provider = 'threads') => (await svc<{ a: { app_id: string; secret_ciphertext: string } | null }>(
  `select engine_platform_app($1) as a`, [provider]))[0]!.a;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OPERATOR}', 'operator@example.test'), ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  threads = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'threads', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  instagram = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'instagram', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  // Google Business Profile: still a platform Own Your Post does not post to by itself.
  linkedin = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'google_business', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  facebook = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'facebook_page', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('platform app credentials', () => {
  it('nobody is an operator until the list names them', async () => {
    expect((await svc<{ ok: boolean }>(`select is_operator($1::uuid) as ok`, [OPERATOR]))[0]!.ok).toBe(false);
    await expect(setApp(OPERATOR)).rejects.toThrow('not_allowed');
    await svc(`insert into engine_config (key, value) values ('operators', $1)`, [`${randomUUID()}, ${OPERATOR}`]);
    expect((await svc<{ ok: boolean }>(`select is_operator($1::uuid) as ok`, [OPERATOR]))[0]!.ok).toBe(true);
    expect((await svc<{ ok: boolean }>(`select is_operator($1::uuid) as ok`, [OWNER]))[0]!.ok).toBe(false);
    expect((await svc<{ ok: boolean }>(`select is_operator(null) as ok`))[0]!.ok).toBe(false);
  });

  it('an operator saves and replaces them; a business owner cannot', async () => {
    await expect(setApp(OWNER)).rejects.toThrow('not_allowed');
    expect(await app()).toBeNull();
    await setApp(OPERATOR);
    expect(await app()).toEqual({ app_id: '1234567890', secret_ciphertext: 'v1.sealed-secret', config_id: null });
    await setApp(OPERATOR, 'threads', '99999', 'v1.sealed-again');
    expect(await app()).toEqual({ app_id: '99999', secret_ciphertext: 'v1.sealed-again', config_id: null });
    expect(await svc(`select provider from platform_apps`)).toHaveLength(1);
  });

  it('Instagram saves its app ID, secret and login configuration ID together, and only that way (0045)', async () => {
    const setIg = (actor: string, appId = '1234567890123456', ciphertext = 'v1.sealed-ig', configId = '24680135790') =>
      svc(`select set_instagram_app($1::uuid, $2, $3, $4)`, [actor, appId, ciphertext, configId]);
    await expect(setApp(OPERATOR, 'instagram')).rejects.toThrow('unknown_provider');
    await expect(setIg(OWNER)).rejects.toThrow('not_allowed');
    await expect(setIg(OPERATOR, 'abc')).rejects.toThrow('bad_app_id');
    await expect(setIg(OPERATOR, undefined, '')).rejects.toThrow('no_secret');
    await expect(setIg(OPERATOR, undefined, undefined, '12ab')).rejects.toThrow('bad_config_id');
    expect(await app('instagram')).toBeNull();
    await setIg(OPERATOR);
    expect(await app('instagram')).toEqual({ app_id: '1234567890123456', secret_ciphertext: 'v1.sealed-ig', config_id: '24680135790' });
    await setIg(OPERATOR, '55555', 'v1.sealed-ig2', '13579');
    expect(await app('instagram')).toEqual({ app_id: '55555', secret_ciphertext: 'v1.sealed-ig2', config_id: '13579' });
    await expect(asUser(db, OPERATOR, (tx) => tx.query(`select set_instagram_app($1::uuid, '11111', 'x', '11111')`, [OPERATOR]))).rejects.toThrow(/permission denied/);
    await svc(`delete from platform_apps where provider = 'instagram'`);
  });

  it('refuses a platform it does not know, a bad app id and an empty secret', async () => {
    await expect(setApp(OPERATOR, 'linkedin')).rejects.toThrow('unknown_provider');
    await expect(setApp(OPERATOR, 'threads', 'abc')).rejects.toThrow('bad_app_id');
    await expect(setApp(OPERATOR, 'threads', '1234567890', '')).rejects.toThrow('no_secret');
  });

  it('members and visitors can never read them or call the functions', async () => {
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OPERATOR, fn)]) {
      await expect(as((tx) => tx.query(`select * from platform_apps`))).resolves.toMatchObject({ rows: [] });
      await expect(as((tx) => tx.query(`update platform_apps set app_id = '11111'`))).resolves.toMatchObject({ affectedRows: 0 });
      await expect(as((tx) => tx.query(`select engine_platform_app('threads')`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select set_platform_app($1::uuid, 'threads', '11111', 'x')`, [OPERATOR]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select is_operator($1::uuid)`, [OPERATOR]))).rejects.toThrow(/permission denied/);
    }
  });
});

describe('connect_account for Threads', () => {
  it('switches a Threads account to automatic and records when its token runs out', async () => {
    const until = new Date(Date.now() + 60 * 86_400_000).toISOString();
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz)`, [OWNER, ws, threads, 'v1.threads', until]);
    const a = (await svc<{ mode: string; token_ref: string; exp: string }>(
      `select publish_mode as mode, token_ref, token_expires_at::text as exp from social_accounts where id = $1::uuid`, [threads]))[0]!;
    expect(a).toMatchObject({ mode: 'auto', token_ref: `account_secrets:${threads}` });
    expect(Date.parse(a.exp)).toBe(Date.parse(until));
    expect((await svc<{ s: unknown }>(`select engine_account_secret($1::uuid) as s`, [threads]))[0]!.s).toEqual({ ciphertext: 'v1.threads', version: 1 });
  });

  it('connects Instagram and Facebook Pages, and still refuses platforms Own Your Post does not post to', async () => {
    await svc(`select set_instagram_app($1::uuid, '22222', 'v1.sealed-ig', '44444')`, [OPERATOR]);
    await setApp(OPERATOR, 'facebook', '33333');
    expect((await app('facebook'))!.app_id).toBe('33333');
    for (const id of [facebook, instagram]) await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, id]);
    expect(await svc(`select publish_mode from social_accounts where id in ($1::uuid, $2::uuid)`, [facebook, instagram])).toEqual([{ publish_mode: 'auto' }, { publish_mode: 'auto' }]);
    await expect(svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, linkedin])).rejects.toThrow('platform_not_supported');
  });
});

describe('forgetting a saved sign-in', () => {
  it('deletes only the sign-in that was read, and marks the account', async () => {
    const forget = async (c: string) => (await svc<{ ok: boolean }>(`select forget_account_secret($1::uuid, $2) as ok`, [instagram, c]))[0]!.ok;
    const status = async () => (await svc<{ s: string }>(`select status::text as s from social_accounts where id = $1::uuid`, [instagram]))[0]!.s;
    expect(await forget('v1.older')).toBe(false);
    expect(await status()).toBe('active');
    expect(await forget('v1.x')).toBe(true);
    expect(await status()).toBe('needs_reauth');
    await expect(asUser(db, OWNER, (tx) => tx.query(`select forget_account_secret($1::uuid, 'v1.x')`, [instagram]))).rejects.toThrow(/permission denied/);
  });

  it('an automatic account that lost its sign-in connects again with a photo post waiting', async () => {
    const photo = (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, source)
       values ($1::uuid, 'ws/x/reconnect', 'x', 'image/jpeg', 1080, 1080, 400000, 'upload') returning id`, [ws]))[0]!.id;
    await svc(`select create_post($1::uuid, $2::uuid, 'Waiting', null, 'America/New_York', $3::jsonb, $4::uuid[], true)`,
      [OWNER, ws, JSON.stringify([{ accountId: instagram, postType: 'feed_image' }]), [photo]]);
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.again')`, [OWNER, ws, instagram]);
    expect((await svc<{ s: { ciphertext: string } }>(`select engine_account_secret($1::uuid) as s`, [instagram]))[0]!.s.ciphertext).toBe('v1.again');
  });
});

describe('what an automatic account may carry', () => {
  const asset = async (mime: string, width: number, height: number, o: { bytes?: number; ms?: number } = {}) => (await svc<{ id: string }>(
    `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, source)
     values ($1::uuid, 'ws/x/' || gen_random_uuid(), 'x', $2, $3, $4, $5, $6, 'upload') returning id`,
    [ws, mime, width, height, o.bytes ?? 400_000, o.ms ?? null]))[0]!.id;
  const post = async (account: string, media: string[]) => {
    const id = (await svc<{ id: string }>(
      `select create_post($1::uuid, $2::uuid, 'Mail day', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
      [OWNER, ws, JSON.stringify([{ accountId: account, postType: 'feed_image' }]), media]))[0]!.id;
    return (await svc<{ post_type: string; media: Record<string, unknown>[] }>(`select post_type, media from post_targets where post_id = $1::uuid`, [id]))[0]!;
  };

  it('Instagram: JPEG photos between 4:5 and 1.91:1, one Reel, nothing else', async () => {
    const jpg = await asset('image/jpeg', 1080, 1350);
    expect(await post(instagram, [jpg])).toMatchObject({ post_type: 'feed_image' });
    expect(await post(instagram, [jpg, await asset('image/jpeg', 1080, 1080)])).toMatchObject({ post_type: 'carousel' });
    await expect(post(instagram, [await asset('image/png', 1080, 1080)])).rejects.toThrow('photo_jpeg_instagram');
    await expect(post(instagram, [await asset('image/jpeg', 1080, 1920)])).rejects.toThrow('photo_shape_instagram');
    const reel = await asset('video/mp4', 1080, 1920, { ms: 20_000, bytes: 9_000_000 });
    const t = await post(instagram, [reel]);
    expect(t.post_type).toBe('reel_short');
    expect(t.media[0]).toMatchObject({ mime: 'video/mp4', durationMs: 20_000 });
    expect((await post(instagram, [jpg])).media[0]).not.toHaveProperty('durationMs');
    await expect(post(instagram, [reel, jpg])).rejects.toThrow('one_video_alone');
    await expect(post(instagram, [await asset('video/webm', 1080, 1920)])).rejects.toThrow('video_type_auto');
    await expect(post(instagram, [await asset('video/mp4', 1080, 1920, { ms: 1_000 })])).rejects.toThrow('video_length_auto');
  });

  it('Facebook: photos, and one upright Reel of up to 90 seconds', async () => {
    expect(await post(facebook, [await asset('image/png', 1080, 1920)])).toMatchObject({ post_type: 'feed_image' });
    expect(await post(facebook, [await asset('video/mp4', 1080, 1920, { ms: 60_000 })])).toMatchObject({ post_type: 'reel_short' });
    await expect(post(facebook, [await asset('video/mp4', 1920, 1080, { ms: 60_000 })])).rejects.toThrow('video_shape_auto');
    await expect(post(facebook, [await asset('video/mp4', 1080, 1920, { ms: 120_000 })])).rejects.toThrow('video_length_auto');
    await expect(post(facebook, [await asset('video/quicktime', 1080, 1920)])).rejects.toThrow('video_type_auto');
  });

  it('Threads: photos under a megabyte, or one video by itself (0061)', async () => {
    expect(await post(threads, [await asset('image/png', 1080, 1920)])).toMatchObject({ post_type: 'feed_image' });
    expect(await post(threads, [await asset('video/mp4', 1080, 1920)])).toMatchObject({ post_type: 'video' });
    await expect(post(threads, [await asset('image/jpeg', 1080, 1080, { bytes: 2_000_000 })])).rejects.toThrow('photo_too_big_auto');
  });
});
