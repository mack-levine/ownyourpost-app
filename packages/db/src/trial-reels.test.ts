// Migration 0070: Instagram trial reels (overrides.trialReel), saved in the same call as the post.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const addAccount = async (platform: string, handle: string) =>
  (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3, $4) as id`, [OWNER, ws, platform, handle]))[0]!.id;
const createPost = async (targets: unknown[]) =>
  (await svc<{ id: string }>(`select create_post($1, $2, 'Kiln opening Saturday', null, 'America/New_York', $3) as id`,
    [OWNER, ws, JSON.stringify(targets)]))[0]!.id;
const trialOf = async (post: string, account: string) =>
  (await svc<{ t: string | null }>(`select overrides ->> 'trialReel' as t from post_targets where post_id = $1 and account_id = $2`, [post, account]))[0]!.t;
const revise = (post: string, targets: unknown[]) =>
  svc(`select revise_post($1, $2, $3, 'Kiln opening Sunday', null, $4, '{}'::uuid[], false)`, [OWNER, ws, post, JSON.stringify(targets)]);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
});
afterAll(async () => db.close());

describe('trial reels', () => {
  it('create_post saves the choice on an Instagram reel, and nowhere else', async () => {
    const ig = await addAccount('instagram', 'pinehillpottery');
    const bsky = await addAccount('bluesky', 'pinehill.bsky.social');
    const post = await createPost([{ accountId: ig, postType: 'reel_short', trialReel: 'manual' }, { accountId: bsky, postType: 'video', trialReel: 'manual' }]);
    expect(await trialOf(post, ig)).toBe('manual');
    expect(await trialOf(post, bsky)).toBeNull();
    const photo = await createPost([{ accountId: ig, postType: 'feed_image', trialReel: 'auto' }]);
    expect(await trialOf(photo, ig)).toBeNull();
    const plain = await createPost([{ accountId: ig, postType: 'reel_short', trialReel: null }]);
    expect(await trialOf(plain, ig)).toBeNull();
  });

  it('revise_post changes or clears it when told, keeps it when the caller leaves it out, and drops it off a reel', async () => {
    const ig = await addAccount('instagram', 'pinehill_two');
    const post = await createPost([{ accountId: ig, postType: 'reel_short', trialReel: 'auto' }]);
    await revise(post, [{ accountId: ig, postType: 'reel_short', caption: 'Own words' }]);
    expect(await trialOf(post, ig)).toBe('auto');
    expect((await svc<{ c: string }>(`select overrides ->> 'caption' as c from post_targets where post_id = $1`, [post]))[0]!.c).toBe('Own words');
    await revise(post, [{ accountId: ig, postType: 'reel_short', trialReel: 'manual' }]);
    expect(await trialOf(post, ig)).toBe('manual');
    await revise(post, [{ accountId: ig, postType: 'reel_short', trialReel: null }]);
    expect(await trialOf(post, ig)).toBeNull();
    await revise(post, [{ accountId: ig, postType: 'reel_short', trialReel: 'auto' }]);
    await revise(post, [{ accountId: ig, postType: 'feed_image' }]);
    expect(await trialOf(post, ig)).toBeNull();
  });

  it('an account added on an edit takes the choice', async () => {
    const bsky = await addAccount('bluesky', 'pinehill3.bsky.social');
    const ig = await addAccount('instagram', 'pinehill_three');
    const post = await createPost([{ accountId: bsky, postType: 'video' }]);
    await revise(post, [{ accountId: bsky, postType: 'video' }, { accountId: ig, postType: 'reel_short', trialReel: 'manual' }]);
    expect(await trialOf(post, ig)).toBe('manual');
  });

  it('a trial reel never repeats: set_post_repeat refuses it, and a repeating post can’t take the choice', async () => {
    const ig = await addAccount('instagram', 'pinehill_five');
    const at = new Date(Date.now() + 48 * 3_600_000).toISOString();
    const make = async (trialReel: string | null) => (await svc<{ id: string }>(
      `select create_post($1, $2, 'Weekly kiln', $3::timestamptz, 'America/New_York', $4) as id`,
      [OWNER, ws, at, JSON.stringify([{ accountId: ig, postType: 'reel_short', trialReel }])]))[0]!.id;
    const repeat = (post: string) => svc(`select set_post_repeat($1, $2, $3, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"weekly","count":3}']);
    const trial = await make('manual');
    await expect(repeat(trial)).rejects.toThrow(/repeat_trial_reel/);
    expect((await svc<{ s: string | null }>(`select series_id as s from posts where id = $1`, [trial]))[0]!.s).toBeNull();
    const normal = await make(null);
    await repeat(normal);
    await expect(svc(`select revise_post($1, $2, $3, 'Weekly kiln', $4::timestamptz, $5, '{}'::uuid[], false)`,
      [OWNER, ws, normal, at, JSON.stringify([{ accountId: ig, postType: 'reel_short', trialReel: 'auto' }])])).rejects.toThrow(/repeat_trial_reel/);
    expect(await trialOf(normal, ig)).toBeNull();
  });

  it('refuses an unknown choice and saves nothing', async () => {
    const ig = await addAccount('instagram', 'pinehill_four');
    await expect(createPost([{ accountId: ig, postType: 'reel_short', trialReel: 'sometimes' }])).rejects.toThrow(/bad_trial_mode/);
    const post = await createPost([{ accountId: ig, postType: 'reel_short', trialReel: 'auto' }]);
    await expect(revise(post, [{ accountId: ig, postType: 'reel_short', trialReel: 'yes' }])).rejects.toThrow(/bad_trial_mode/);
    expect(await trialOf(post, ig)).toBe('auto');
  });
});
