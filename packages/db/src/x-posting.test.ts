// Migration 0052: X accounts become automatic, what they may carry, X's client ID, and the monthly X post cap.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let xId: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const reserve = async () => (await svc<{ r: { ok: boolean; cap: number | null; used: number; month?: string } }>(`select engine_x_reserve_post() as r`))[0]!.r;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  xId = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x'::platform, '@PineHillPottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('X accounts', () => {
  it('connect and become automatic', async () => {
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', now() + interval '2 hours')`, [OWNER, ws, xId]);
    expect((await svc<{ m: string }>(`select publish_mode as m from social_accounts where id = $1::uuid`, [xId]))[0]!.m).toBe('auto');
  });

  it('carry words, up to 4 photos, or one MP4 video X takes', async () => {
    const asset = async (mime: string, width: number, height: number, bytes = 400_000, durationMs: number | null = null) => (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, source)
       values ($1::uuid, 'ws/x/' || gen_random_uuid(), 'x', $2, $3, $4, $5, $6, 'upload') returning id`, [ws, mime, width, height, bytes, durationMs]))[0]!.id;
    const post = async (media: string[]) => {
      const id = (await svc<{ id: string }>(
        `select create_post($1::uuid, $2::uuid, 'Kiln day', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
        [OWNER, ws, JSON.stringify([{ accountId: xId, postType: 'feed_image' }]), media]))[0]!.id;
      return (await svc<{ post_type: string }>(`select post_type from post_targets where post_id = $1::uuid`, [id]))[0]!.post_type;
    };
    expect(await post(await Promise.all([1, 2, 3, 4].map(() => asset('image/webp', 1080, 1080))))).toBe('feed_image');
    await expect(post(await Promise.all([1, 2, 3, 4, 5].map(() => asset('image/jpeg', 1080, 1080))))).rejects.toThrow('x_photos_auto');
    await expect(post([await asset('image/jpeg', 1080, 1080, 6_000_000)])).rejects.toThrow('x_photos_auto');
    await expect(post([await asset('image/gif', 480, 480), await asset('image/jpeg', 1080, 1080)])).rejects.toThrow('x_photos_auto');
    expect(await post([await asset('video/mp4', 1280, 720, 9_000_000, 20_000)])).toBe('video');
    expect(await post([await asset('video/mp4', 1080, 1920, 9_000_000, 20_000)])).toBe('video');
    await expect(post([await asset('video/mp4', 1080, 2400, 9_000_000, 20_000)])).rejects.toThrow('x_video_auto');
    await expect(post([await asset('video/quicktime', 1280, 720)])).rejects.toThrow('x_video_auto');
    await expect(post([await asset('video/mp4', 1280, 720), await asset('image/jpeg', 100, 100)])).rejects.toThrow('x_video_auto');
  });
});

describe("X's client ID", () => {
  it('is letters and digits, saved by operators only', async () => {
    await expect(svc(`select set_x_app($1, 'aBcDeFgHiJkLmNoP12', 'v1.sealed')`, [OWNER])).rejects.toThrow('not_allowed');
    await svc(`insert into engine_config (key, value) values ('operators', $1) on conflict (key) do update set value = excluded.value`, [OWNER]);
    await expect(svc(`select set_x_app($1, 'bad id!', 'v1.sealed')`, [OWNER])).rejects.toThrow('bad_app_id');
    await svc(`select set_x_app($1, 'aBcDeFgHiJkLmNoP12', 'v1.sealed')`, [OWNER]);
    expect((await svc<{ a: { app_id: string } }>(`select engine_platform_app('x') as a`))[0]!.a.app_id).toBe('aBcDeFgHiJkLmNoP12');
    // Meta's stay numbers only.
    await expect(svc(`insert into platform_apps (provider, app_id, secret_ciphertext) values ('threads', 'abcdefghijk', 'v1.s')`)).rejects.toThrow(/check constraint/);
  });
});

describe('the monthly X post cap', () => {
  it('has no limit while unset or blank, but still counts each post', async () => {
    expect(await reserve()).toMatchObject({ ok: true, cap: null, used: 1 });
    await svc(`insert into engine_config (key, value) values ('x_monthly_post_cap', E' \\t\\n')`);
    expect(await reserve()).toMatchObject({ ok: true, cap: null, used: 2 });
    await svc(`update engine_config set value = '2020-01|0' where key = 'x_posts_used'`);
  });

  it('is off at 0, so nothing is spent', async () => {
    await svc(`update engine_config set value = '0' where key = 'x_monthly_post_cap'`);
    expect(await reserve()).toEqual({ ok: false, cap: 0, used: 0 });
  });

  it('takes one post at a time up to the cap, and gives one back', async () => {
    await svc(`update engine_config set value = '2' where key = 'x_monthly_post_cap'`);
    const first = await reserve();
    expect(first).toMatchObject({ ok: true, cap: 2, used: 1, month: expect.stringMatching(/^\d{4}-\d{2}$/) });
    expect(await reserve()).toMatchObject({ ok: true, cap: 2, used: 2 });
    expect(await reserve()).toEqual({ ok: false, cap: 2, used: 2 });
    await svc(`select engine_x_release_post($1)`, [first.month]);
    expect(await reserve()).toMatchObject({ ok: true, cap: 2, used: 2 });
  });

  it('starts again in a new month, and a slot from last month never frees one in this month', async () => {
    await svc(`update engine_config set value = '2020-01|2' where key = 'x_posts_used'`);
    expect(await reserve()).toMatchObject({ ok: true, cap: 2, used: 1 });
    await svc(`select engine_x_release_post('2020-01')`);
    expect(await reserve()).toMatchObject({ ok: true, cap: 2, used: 2 });
  });

  it('members and visitors can never call it', async () => {
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select engine_x_reserve_post()`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select set_x_app('${OWNER}', 'aBcDeFgHiJkLmNoP12', 'v1')`))).rejects.toThrow(/permission denied/);
    }
  });
});
