// Migration 0064: LinkedIn accounts become automatic, what they may carry, and LinkedIn's client ID.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let liId: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  liId = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'linkedin'::platform, 'pat-potter') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('LinkedIn accounts', () => {
  it('connect, become automatic, and keep the 60-day end date for the expiring alert', async () => {
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', '2027-02-14T15:00:00Z')`, [OWNER, ws, liId]);
    const [row] = await svc<{ m: string; e: Date }>(`select publish_mode as m, token_expires_at as e from social_accounts where id = $1::uuid`, [liId]);
    expect(row!.m).toBe('auto');
    expect(new Date(row!.e).toISOString()).toBe('2027-02-14T15:00:00.000Z');
  });

  it('carry words, one photo, or one MP4 video', async () => {
    const asset = async (mime: string, width: number, height: number, bytes = 400_000, durationMs: number | null = null) => (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, source)
       values ($1::uuid, 'ws/li/' || gen_random_uuid(), 'x', $2, $3, $4, $5, $6, 'upload') returning id`, [ws, mime, width, height, bytes, durationMs]))[0]!.id;
    const post = async (media: string[]) => {
      const id = (await svc<{ id: string }>(
        `select create_post($1::uuid, $2::uuid, 'Kiln day', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
        [OWNER, ws, JSON.stringify([{ accountId: liId, postType: 'feed_image' }]), media]))[0]!.id;
      return (await svc<{ post_type: string }>(`select post_type from post_targets where post_id = $1::uuid`, [id]))[0]!.post_type;
    };
    expect(await post([await asset('image/jpeg', 1080, 1080)])).toBe('feed_image');
    expect(await post([await asset('image/gif', 480, 480)])).toBe('feed_image');
    await expect(post([await asset('image/jpeg', 1080, 1080), await asset('image/jpeg', 1080, 1080)])).rejects.toThrow('linkedin_one_item');
    await expect(post([await asset('image/webp', 1080, 1080)])).rejects.toThrow('linkedin_photo_auto');
    await expect(post([await asset('image/jpeg', 1080, 1080, 11_000_000)])).rejects.toThrow('linkedin_photo_auto');
    await expect(post([await asset('image/png', 7000, 7000)])).rejects.toThrow('linkedin_photo_auto');
    expect(await post([await asset('video/mp4', 1080, 1920, 9_000_000, 20_000)])).toBe('video');
    await expect(post([await asset('video/mp4', 1080, 1920, 9_000_000, 2_000)])).rejects.toThrow('linkedin_video_auto');
    await expect(post([await asset('video/quicktime', 1280, 720, 9_000_000, 20_000)])).rejects.toThrow('linkedin_video_auto');
    await expect(post([await asset('video/mp4', 1280, 720, 60_000_000, 20_000)])).rejects.toThrow('linkedin_video_auto');
  });

  it('leave X and the other platforms as they were', async () => {
    const xId = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x'::platform, '@PineHill') as id`, [OWNER, ws]))[0]!.id;
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', null)`, [OWNER, ws, xId]);
    const gbp = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'google_business'::platform, 'pine-hill-pottery') as id`, [OWNER, ws]))[0]!.id;
    await expect(svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', null)`, [OWNER, ws, gbp])).rejects.toThrow('platform_not_supported');
  });
});

describe("LinkedIn's client ID", () => {
  it('is letters and digits, saved by operators only', async () => {
    await expect(svc(`select set_linkedin_app($1, '78abcdefgh1234', 'v1.sealed')`, [OWNER])).rejects.toThrow('not_allowed');
    await svc(`insert into engine_config (key, value) values ('operators', $1) on conflict (key) do update set value = excluded.value`, [OWNER]);
    await expect(svc(`select set_linkedin_app($1, 'bad id!', 'v1.sealed')`, [OWNER])).rejects.toThrow('bad_app_id');
    await svc(`select set_linkedin_app($1, '78abcdefgh1234', 'v1.sealed')`, [OWNER]);
    expect((await svc<{ a: { app_id: string } }>(`select engine_platform_app('linkedin') as a`))[0]!.a.app_id).toBe('78abcdefgh1234');
    await expect(svc(`insert into platform_apps (provider, app_id, secret_ciphertext) values ('threads', 'abcdefghijk', 'v1.s')`)).rejects.toThrow(/check constraint/);
  });
});

describe('one LinkedIn member per business', () => {
  it('keeps the member on the account and refuses a second account in the business signed in as the same member', async () => {
    const [ws2] = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Second Shop', 'America/New_York', null) as id`, [OWNER]));
    const add = async (w: string, handle: string) => (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'linkedin'::platform, $3) as id`, [OWNER, w, handle]))[0]!.id;
    const connect = (w: string, id: string, member: string) =>
      svc(`select connect_linkedin_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', '2027-02-14T15:00:00Z', $4)`, [OWNER, w, id, member]);
    const first = await add(ws2!.id, 'pat-one');
    const second = await add(ws2!.id, 'pat-two');
    await connect(ws2!.id, first, 'memberA');
    expect((await svc<{ m: string; p: string }>(`select platform_member_id as m, publish_mode as p from social_accounts where id = $1::uuid`, [first]))[0])
      .toEqual({ m: 'memberA', p: 'auto' });
    await expect(connect(ws2!.id, second, 'memberA')).rejects.toThrow('member_taken');
    expect((await svc<{ p: string }>(`select publish_mode as p from social_accounts where id = $1::uuid`, [second]))[0]!.p).toBe('assisted');
    // Connecting the same account again, and the same member in another business, are fine.
    await connect(ws2!.id, first, 'memberA');
    await connect(ws, liId, 'memberA');
    // An automatic account is never moved to another member. Posted by hand, it may be, but only once none of
    // its posts is waiting: going back to posting by hand keeps them, and they would go out as the new member.
    await expect(connect(ws2!.id, first, 'memberB')).rejects.toThrow('other_member');
    expect((await svc<{ m: string }>(`select platform_member_id as m from social_accounts where id = $1::uuid`, [first]))[0]!.m).toBe('memberA');
    const post = (await svc<{ id: string }>(
      `select create_post($1::uuid, $2::uuid, 'Kiln day', now() + interval '1 day', 'America/New_York', $3::jsonb, '{}'::uuid[], true) as id`,
      [OWNER, ws2!.id, JSON.stringify([{ accountId: first, postType: 'text' }])]))[0]!.id;
    await svc(`select account_post_by_hand($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws2!.id, first]);
    await expect(connect(ws2!.id, first, 'memberB')).rejects.toThrow('other_member_posts_waiting');
    await connect(ws2!.id, first, 'memberA'); // the same member is fine
    await svc(`select account_post_by_hand($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws2!.id, first]);
    await svc(`update post_targets set status = 'cancelled' where post_id = $1::uuid`, [post]);
    await connect(ws2!.id, first, 'memberB');
    expect((await svc<{ m: string; p: string }>(`select platform_member_id as m, publish_mode as p from social_accounts where id = $1::uuid`, [first]))[0])
      .toEqual({ m: 'memberB', p: 'auto' });
    // Once the first is removed, the second may take that member.
    await svc(`update social_accounts set removed_at = now() where id = $1::uuid`, [first]);
    await connect(ws2!.id, second, 'memberA');
    await expect(connect(ws2!.id, second, '../x')).rejects.toThrow('bad_member');
  });
});
