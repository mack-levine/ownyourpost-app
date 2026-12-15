// Migration 0041: Mastodon, Telegram, Discord and Slack accounts, connecting them, what each automatic account
// may carry, and Own Your Post's registration on each Mastodon server.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;
const ids: Record<string, string> = {};

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const add = async (platform: string, handle: string) =>
  (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3::platform, $4) as id`, [OWNER, ws, platform, handle]))[0]!.id;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  ids.mastodon = await add('mastodon', '@PineHillPottery@Mastodon.Social');
  ids.telegram = await add('telegram', '@pinehillpottery');
  ids.discord = await add('discord', 'pinehill-news');
  ids.slack = await add('slack', 'announcements');
});
afterAll(async () => db.close());

describe('the four platforms', () => {
  it('have names', async () => {
    const rows = await svc<{ l: string }>(`select platform_label(p::platform) as l from unnest(array['mastodon','telegram','discord','slack','bluesky']) p`);
    expect(rows.map((r) => r.l)).toEqual(['Mastodon', 'Telegram', 'Discord', 'Slack', 'Bluesky']);
  });

  it('a Mastodon handle is name@server, saved in lower case', async () => {
    expect((await svc<{ handle: string }>(`select handle from social_accounts where id = $1::uuid`, [ids.mastodon]))[0]!.handle)
      .toBe('pinehillpottery@mastodon.social');
    for (const bad of ['pinehillpottery', 'pinehill@localhost', 'pinehill@mastodon.social/x', 'a.b@mastodon.social', 'pinehill@-x.social']) {
      await expect(add('mastodon', bad)).rejects.toThrow('bad_handle');
    }
    // Everywhere else an @ in the middle is still refused.
    await expect(add('telegram', 'pinehill@mastodon.social')).rejects.toThrow('bad_handle');
    expect(await add('telegram', '-1001234567890')).toBeTruthy();
  });

  it('connect and become automatic', async () => {
    for (const id of Object.values(ids)) await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, id]);
    const rows = await svc<{ m: string }>(`select publish_mode as m from social_accounts where id = any($1::uuid[])`, [Object.values(ids)]);
    expect(rows.map((r) => r.m)).toEqual(['auto', 'auto', 'auto', 'auto']);
    const yt = await add('youtube', 'pinehillpottery');
    await expect(svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, yt])).rejects.toThrow('platform_not_supported');
  });
});

describe('what each may carry', () => {
  const asset = async (mime: string, width: number, height: number, bytes = 400_000) => (await svc<{ id: string }>(
    `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, source)
     values ($1::uuid, 'ws/x/' || gen_random_uuid(), 'x', $2, $3, $4, $5, 'upload') returning id`, [ws, mime, width, height, bytes]))[0]!.id;
  const post = async (account: string, media: string[]) => {
    const id = (await svc<{ id: string }>(
      `select create_post($1::uuid, $2::uuid, 'Mail day', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
      [OWNER, ws, JSON.stringify([{ accountId: account, postType: 'feed_image' }]), media]))[0]!.id;
    return (await svc<{ post_type: string }>(`select post_type from post_targets where post_id = $1::uuid`, [id]))[0]!.post_type;
  };
  const photos = (n: number, mime = 'image/jpeg') => Promise.all(Array.from({ length: n }, () => asset(mime, 1080, 1080)));

  it('Mastodon: up to 4 photos, or one video', async () => {
    expect(await post(ids.mastodon!, await photos(4, 'image/webp'))).toBe('feed_image');
    await expect(post(ids.mastodon!, await photos(5))).rejects.toThrow('too_many_photos_auto');
    expect(await post(ids.mastodon!, [await asset('video/webm', 1920, 1080, 40_000_000)])).toBe('video');
    await expect(post(ids.mastodon!, [await asset('video/mp4', 1080, 1920), await asset('image/jpeg', 1, 1)])).rejects.toThrow('one_video_alone');
  });

  it('Telegram: up to 10 photos of 10 MB, no wider than 20:1 or 10000 in all; one MP4 of 50 MB', async () => {
    expect(await post(ids.telegram!, await photos(10))).toBe('feed_image');
    // create_post's own limit of 10 photos speaks first.
    await expect(post(ids.telegram!, await photos(11))).rejects.toThrow('too_many_photos');
    await expect(post(ids.telegram!, [await asset('image/webp', 1080, 1080)])).rejects.toThrow('photo_type_auto');
    await expect(post(ids.telegram!, [await asset('image/jpeg', 6000, 5000)])).rejects.toThrow('photo_shape_auto');
    await expect(post(ids.telegram!, [await asset('image/jpeg', 1080, 1080, 11_000_000)])).rejects.toThrow('photo_too_big_auto');
    expect(await post(ids.telegram!, [await asset('video/mp4', 1080, 1920, 49_000_000)])).toBe('video');
    await expect(post(ids.telegram!, [await asset('video/quicktime', 1080, 1920)])).rejects.toThrow('video_type_auto');
  });

  it('Discord: 20 MiB a file and 25 MiB in all', async () => {
    expect(await post(ids.discord!, [await asset('image/gif', 500, 500, 20_000_000)])).toBe('feed_image');
    await expect(post(ids.discord!, [await asset('image/png', 500, 500, 15_000_000), await asset('image/png', 500, 500, 15_000_000)])).rejects.toThrow('too_big_discord');
    await expect(post(ids.discord!, [await asset('video/mp4', 1080, 1920, 30_000_000)])).rejects.toThrow('video_too_big_auto');
  });

  it('Slack: PNG, JPEG or GIF photos, one MP4 or MOV', async () => {
    expect(await post(ids.slack!, await photos(3, 'image/png'))).toBe('feed_image');
    await expect(post(ids.slack!, [await asset('image/webp', 500, 500)])).rejects.toThrow('photo_type_auto');
    expect(await post(ids.slack!, [await asset('video/quicktime', 1920, 1080)])).toBe('video');
  });

  it('Bluesky: up to 4 photos, or one MP4 of 50 MiB (0060)', async () => {
    const bluesky = await add('bluesky', 'pinehill.bsky.social');
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, bluesky]);
    expect(await post(bluesky, await photos(2))).toBe('feed_image');
    expect(await post(bluesky, [await asset('video/mp4', 1920, 1080, 45_000_000)])).toBe('video');
    await expect(post(bluesky, [await asset('video/quicktime', 1080, 1920)])).rejects.toThrow('video_type_auto');
    await expect(post(bluesky, [await asset('video/mp4', 1080, 1920, 120_000_000)])).rejects.toThrow('video_too_big_auto');
    await expect(post(bluesky, [await asset('video/mp4', 1080, 1920), await asset('image/jpeg', 1, 1)])).rejects.toThrow('one_video_alone');
  });

  it('Threads: one MP4 or MOV of 50 MiB (0061)', async () => {
    const threads = await add('threads', 'pinehillpottery');
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, threads]);
    expect(await post(threads, await photos(2))).toBe('carousel');
    expect(await post(threads, [await asset('video/quicktime', 1920, 1080, 45_000_000)])).toBe('video');
    await expect(post(threads, [await asset('video/webm', 1080, 1920)])).rejects.toThrow('video_type_auto');
    await expect(post(threads, [await asset('video/mp4', 1080, 1920, 60_000_000)])).rejects.toThrow('video_too_big_auto');
  });
});

describe('Mastodon server registrations', () => {
  const save = (host: string, client = 'client-1', secret = 'v1.secret') =>
    svc<{ a: unknown }>(`select save_mastodon_app($1, 'https://app.example.test/api/connect/mastodon/callback', $2, $3) as a`, [host, client, secret]);

  it('the first saved wins, and it is read back by server and return address', async () => {
    expect((await save('Mastodon.Social'))[0]!.a).toEqual({ client_id: 'client-1', secret_ciphertext: 'v1.secret' });
    expect((await save('mastodon.social', 'client-2', 'v1.other'))[0]!.a).toEqual({ client_id: 'client-1', secret_ciphertext: 'v1.secret' });
    const other = await svc<{ a: unknown }>(`select engine_mastodon_app('mastodon.social', 'https://elsewhere.example.test/cb') as a`);
    expect(other[0]!.a).toBeNull();
    await expect(save('localhost')).rejects.toThrow(/check constraint/);
  });

  it('an unreadable registration is replaced only if it is still the one that was read', async () => {
    const replace = (old: string, secret: string) => svc<{ a: unknown }>(
      `select replace_mastodon_app('mastodon.social', 'https://app.example.test/api/connect/mastodon/callback', 'client-9', $1, $2) as a`, [secret, old]);
    expect((await replace('v1.not-the-saved-one', 'v1.new'))[0]!.a).toEqual({ client_id: 'client-1', secret_ciphertext: 'v1.secret' });
    expect((await replace('v1.secret', 'v1.new'))[0]!.a).toEqual({ client_id: 'client-9', secret_ciphertext: 'v1.new' });
  });

  it('members and visitors can never read them or call the functions', async () => {
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select * from mastodon_apps`))).resolves.toMatchObject({ rows: [] });
      await expect(as((tx) => tx.query(`select engine_mastodon_app('mastodon.social', 'x')`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select save_mastodon_app('a.social', 'https://x', 'c', 's')`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select replace_mastodon_app('a.social', 'https://x', 'c', 's', 'o')`))).rejects.toThrow(/permission denied/);
    }
  });
});
