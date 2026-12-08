// Migration 0016: the read-only schedule feed. A key reads only its own businesses, only while it is live.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const KEY = 'k'.repeat(48);
const HASH = createHash('sha256').update(KEY).digest('hex');
let db: TestDb;
let zip: string;
let other: string;
let x: string;
let otherX: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const post = async (ws: string, acct: string, caption: string, at: string | null) =>
  (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, $3, $4::timestamptz, 'America/New_York', $5::jsonb) as id`,
    [OWNER, ws, caption, at, JSON.stringify([{ accountId: acct, postType: 'text' }])]))[0]!.id;
type Feed = { label: string; truncated: boolean; posts: { business: string; caption: string; status: string; handle: string; photos: number }[] } | null;
const feed = async (hash = HASH, from = inHours(-48), to = inHours(24 * 14)) =>
  (await svc<{ f: Feed }>(`select feed_schedule($1, $2::timestamptz, $3::timestamptz) as f`, [hash, from, to]))[0]!.f;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  zip = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co 2', 'Other Business', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  x = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as id`, [OWNER, zip]))[0]!.id;
  otherX = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'otherbiz') as id`, [OWNER, other]))[0]!.id;
  await svc(`insert into feed_keys (label, key_sha256, workspace_ids) values ('Grok', $1, array[$2::uuid])`, [HASH, zip]);
});
afterAll(async () => db.close());

describe('read-only schedule feed', () => {
  it('lists the key’s own businesses: timed posts in the window and untimed drafts, not cancelled ones', async () => {
    await post(zip, x, 'Mail day tomorrow', inHours(20));
    await post(zip, x, 'Draft with no time', null);
    await post(zip, x, 'Next month', inHours(24 * 40));
    const gone = await post(zip, x, 'Cancelled one', inHours(30));
    const t = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [gone]))[0]!.id;
    await svc(`select move_target($1::uuid, 'cancelled', '{}'::jsonb, 'test', $2::uuid)`, [t, OWNER]);
    await post(other, otherX, 'Another business', inHours(5));

    const f = (await feed())!;
    expect(f.label).toBe('Grok');
    expect(f.truncated).toBe(false);
    expect(f.posts.map((p) => p.caption)).toEqual(['Mail day tomorrow', 'Draft with no time']);
    expect(f.posts[0]).toMatchObject({ business: 'Pine Hill Pottery', handle: 'pinehillpottery', status: 'scheduled', photos: 0 });
  });

  it('lists a post scheduled inside the platform\u2019s own app, with the app\u2019s name (0025)', async () => {
    const inApp = await post(zip, x, 'Posts from TikTok Studio', inHours(26));
    const t = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [inApp]))[0]!.id;
    expect(await svc<{ ok: boolean }>(`select mark_scheduled_in_app($1::uuid, $2::uuid, ' TikTok Studio ') as ok`, [OWNER, t])).toEqual([{ ok: true }]);
    const row = (await feed())!.posts.find((p) => p.caption === 'Posts from TikTok Studio') as unknown as { status: string; scheduled_in_app: string };
    expect(row).toMatchObject({ status: 'scheduled_in_app', scheduled_in_app: 'TikTok Studio' });
    // A plain cancelled post is still left out (the first test checks 'Cancelled one').
    expect((await feed())!.posts.map((p) => p.caption)).not.toContain('Cancelled one');
  });

  it('says so when it stops at 500 posts', async () => {
    await svc(`insert into posts (id, workspace_id, author_kind, author_id, base_caption, status, scheduled_tz)
      select gen_random_uuid(), $1::uuid, 'user', $2::uuid, 'Bulk draft', 'draft', 'America/New_York' from generate_series(1, 500)`, [zip, OWNER]);
    await svc(`insert into post_targets (post_id, account_id, status, post_type)
      select p.id, $1::uuid, 'draft', 'text' from posts p where p.base_caption = 'Bulk draft'`, [x]);
    const f = (await feed())!;
    expect(f.truncated).toBe(true);
    expect(f.posts).toHaveLength(500);
    expect(f.posts[0]!.caption).toBe('Mail day tomorrow');
    await svc(`delete from post_targets where post_id in (select id from posts where base_caption = 'Bulk draft')`);
    await svc(`delete from posts where base_caption = 'Bulk draft'`);
  });

  it('records when the key was last used', async () => {
    const used = await svc<{ at: string | null }>(`select last_used_at as at from feed_keys`);
    expect(used[0]!.at).not.toBeNull();
  });

  it('gives nothing for an unknown, malformed or revoked key, and refuses a bad window', async () => {
    expect(await feed('0'.repeat(64))).toBeNull();
    expect(await feed('short')).toBeNull();
    await expect(feed(HASH, inHours(10), inHours(5))).rejects.toThrow('bad_range');
    await expect(feed(HASH, inHours(-1), inHours(24 * 80))).rejects.toThrow('bad_range');
    await svc(`update feed_keys set revoked_at = now()`);
    expect(await feed()).toBeNull();
    await svc(`update feed_keys set revoked_at = null`);
  });

  it('members and visitors can neither read the keys nor call the feed', async () => {
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select * from feed_keys`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select feed_schedule($1, now(), now() + interval '1 day')`, [HASH]))).rejects.toThrow(/permission denied/);
    }
  });
});
