// Migration 0017: revise, delete, restore, label, results and photo descriptions.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
let db: TestDb;
let ws: string;
let x: string;
let bsky: string;
let threads: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const targetsOf = (...ids: (string | { accountId: string; caption?: string })[]) =>
  JSON.stringify(ids.map((i) => (typeof i === 'string' ? { accountId: i } : i)));
const newPost = async (at: string | null, accounts: string[], actor = OWNER, media: string[] = []) =>
  (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'First words', $3::timestamptz, 'America/New_York', $4::jsonb, $5::uuid[], true) as id`,
    [actor, ws, at, targetsOf(...accounts), media]))[0]!.id;
const revise = (post: string, caption: string, at: string | null, targets: string, media: string[] = [], actor = OWNER) =>
  svc(`select revise_post($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz, $6::jsonb, $7::uuid[], true)`, [actor, ws, post, caption, at, targets, media]);
const live = async (post: string) => svc<{ account_id: string; status: string; caption: string | null; photos: number }>(
  `select account_id, status::text, overrides ->> 'caption' as caption, jsonb_array_length(media) as photos
   from post_targets where post_id = $1::uuid and status <> 'cancelled'`, [post]);
const photo = async (bytes = 5000) => {
  const id = randomUUID();
  await svc(`insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, source)
    values ($1::uuid, $2::uuid, $3, $4, 'image/jpeg', 800, 600, $5, 'upload')`, [id, ws, `ws/${ws}/originals/${id}/p.jpg`, id.replace(/-/g, '').padEnd(64, '0'), bytes]);
  return id;
};

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test'), ('${VIEWER}', 'viewer@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'editor')`, [OWNER, ws, EDITOR]);
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'viewer')`, [OWNER, ws, VIEWER]);
  x = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  bsky = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'zip.bsky.social') as id`, [OWNER, ws]))[0]!.id;
  threads = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'threads', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('revise_post', () => {
  it('never approves: an account an owner adds to a waiting post, or swaps in, waits too (0073)', async () => {
    const at = inHours(5);
    const added = await newPost(at, [x], EDITOR);
    await revise(added, 'First words', at, targetsOf(x, bsky));
    expect((await live(added)).map((r) => r.status)).toEqual(['pending_approval', 'pending_approval']);

    const swapped = await newPost(at, [x], EDITOR);
    await revise(swapped, 'First words', at, targetsOf(bsky));
    expect(await live(swapped)).toMatchObject([{ account_id: bsky, status: 'pending_approval' }]);
    await revise(swapped, 'First words', at, targetsOf(x));
    expect(await live(swapped)).toMatchObject([{ account_id: x, status: 'pending_approval' }]);
    const later = inHours(8);
    await revise(swapped, 'First words', later, targetsOf(x, threads));
    expect((await live(swapped)).map((r) => r.status)).toEqual(['pending_approval', 'pending_approval']);

    // One yes covers every account, at the post's time.
    for (const [post, time] of [[added, at], [swapped, later]] as const) {
      const due = async () => (await svc<{ s: string; d: string }>(
        `select status::text as s, due_at as d from post_targets where post_id = $1::uuid and status <> 'cancelled'`, [post])).map((r) => [r.s, new Date(r.d).toISOString()]);
      expect(await due()).toEqual([['pending_approval', time], ['pending_approval', time]]);
      await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, (select content_version from posts where id = $3::uuid), true, null)`, [OWNER, ws, post]);
      expect(await due()).toEqual([['scheduled', time], ['scheduled', time]]);
    }
  });

  it('an account an owner adds to a post already on the schedule is scheduled with it', async () => {
    const at = inHours(5);
    const post = await newPost(at, [x]);
    await revise(post, 'First words', at, targetsOf(x, bsky));
    expect((await live(post)).map((r) => r.status)).toEqual(['scheduled', 'scheduled']);
  });

  it('changes the words, the time, the accounts and each account’s own wording in one go', async () => {
    const post = await newPost(inHours(5), [x, bsky]);
    const later = inHours(9);
    await revise(post, 'New words', later, targetsOf({ accountId: x, caption: 'Short for X' }, threads));
    const rows = await live(post);
    expect(rows.map((r) => r.account_id).sort()).toEqual([x, threads].sort());
    expect(rows.every((r) => r.status === 'scheduled')).toBe(true);
    expect(rows.find((r) => r.account_id === x)!.caption).toBe('Short for X');
    expect(rows.find((r) => r.account_id === threads)!.caption).toBeNull();
    const p = (await svc<{ c: string; at: string; v: number }>(`select base_caption as c, scheduled_at as at, content_version as v from posts where id = $1::uuid`, [post]))[0]!;
    expect(p.c).toBe('New words');
    expect(new Date(p.at).toISOString()).toBe(later);
    expect(p.v).toBe(2);
    const dropped = await svc<{ status: string }>(`select status::text from post_targets where post_id = $1::uuid and account_id = $2::uuid`, [post, bsky]);
    expect(dropped[0]!.status).toBe('cancelled');
  });

  it('replaces the photos, in the order given', async () => {
    const [a, b, c] = [await photo(), await photo(), await photo()];
    const post = await newPost(null, [x], OWNER, [a]);
    await revise(post, 'With photos', null, targetsOf(x), [c, b]);
    const order = await svc<{ asset_id: string }>(`select asset_id from post_media where post_id = $1::uuid order by position`, [post]);
    expect(order.map((r) => r.asset_id)).toEqual([c, b]);
    await revise(post, 'No photos now', null, targetsOf(x), []);
    expect(await svc(`select 1 from post_media where post_id = $1::uuid`, [post])).toHaveLength(0);
  });

  it('a hand-posted photo post carries its photos’ details for the pre-flight check; a text row does not (0019)', async () => {
    const [a, b] = [await photo(), await photo()];
    const asPhoto = JSON.stringify([{ accountId: x, postType: 'feed_image' }, { accountId: bsky }]);
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'With a photo', $3::timestamptz, 'America/New_York', $4::jsonb, $5::uuid[], true) as id`,
      [OWNER, ws, inHours(5), asPhoto, [a]]))[0]!.id;
    const first = await svc<{ account_id: string; post_type: string; media: { assetId: string; width: number }[] }>(
      `select account_id, post_type::text, media from post_targets where post_id = $1::uuid`, [post]);
    expect(first.find((r) => r.account_id === x)!.media.map((m) => m.assetId)).toEqual([a]);
    expect(first.find((r) => r.account_id === x)!.media[0]!.width).toBe(800);
    expect(first.find((r) => r.account_id === bsky)!.media).toEqual([]); // left as text, as the daily desk does

    await revise(post, 'Two photos now', inHours(6), asPhoto, [b, a]);
    const second = await svc<{ account_id: string; media: { assetId: string }[] }>(
      `select account_id, media from post_targets where post_id = $1::uuid and status <> 'cancelled'`, [post]);
    expect(second.find((r) => r.account_id === x)!.media.map((m) => m.assetId)).toEqual([b, a]);
    expect(second.find((r) => r.account_id === bsky)!.media).toEqual([]);

    await revise(post, 'No photo', inHours(6), targetsOf(x, bsky), []);
    expect((await live(post)).every((r) => r.photos === 0)).toBe(true);
  });

  it('a post that needs a look can be edited: saving clears the problem and puts it back on the schedule (0020)', async () => {
    const flag = (target: string) => svc(
      `select engine_update_target($1::uuid, '{"status":"scheduled"}'::jsonb, 'at_risk', $2::jsonb, 'pre-flight: test', 'system', null)`,
      [target, JSON.stringify({ preflightAt: Date.now(), lastError: { class: 'user_fixable', code: 'preflight.caption.too_long', message: 'Too long.', action: 'Edit the post to fix it.', affectsAccount: false } })]);
    const row = async (target: string) => (await svc<{ status: string; code: string | null; preflight_at: string | null }>(
      `select status::text, last_error_code as code, preflight_at from post_targets where id = $1::uuid`, [target]))[0]!;

    // Before its time: the edit keeps the time and the engine will check it again.
    const at = inHours(5);
    const post = await newPost(at, [x]);
    const target = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [post]))[0]!.id;
    await flag(target);
    expect((await row(target)).status).toBe('at_risk');
    await revise(post, 'Shorter words', at, targetsOf(x));
    expect(await row(target)).toEqual({ status: 'scheduled', code: null, preflight_at: null });

    // After its time has passed: the fix may keep that time, so the post goes to its owner straight away.
    const late = await newPost(inHours(5), [x]);
    const lateTarget = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [late]))[0]!.id;
    const past = new Date(Date.now() - 20 * 60_000).toISOString();
    await svc(`update posts set scheduled_at = $2::timestamptz where id = $1::uuid`, [late, past]);
    await svc(`update post_targets set due_at = $2::timestamptz where id = $1::uuid`, [lateTarget, past]);
    await flag(lateTarget);
    await revise(late, 'Fixed after its time', past, targetsOf(x));
    expect(await row(lateTarget)).toEqual({ status: 'scheduled', code: null, preflight_at: null });

    // Moving it to another day works too, and a viewer still cannot touch it.
    await flag(lateTarget);
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [VIEWER, ws, late, inHours(30)])).rejects.toThrow(/not_allowed/);
    await svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, late, inHours(30)]);
    expect((await row(lateTarget)).status).toBe('scheduled');
  });

  it('an editor’s revision waits for approval; a viewer cannot revise', async () => {
    const post = await newPost(null, [x]);
    await revise(post, 'From the editor', inHours(6), targetsOf(x, bsky), [], EDITOR);
    expect((await live(post)).map((r) => r.status)).toEqual(['pending_approval', 'pending_approval']);
    await expect(revise(post, 'Nope', null, targetsOf(x), [], VIEWER)).rejects.toThrow('not_allowed');
  });

  it('refuses no accounts, an unknown account, a repeated account, and a post that already went out', async () => {
    const post = await newPost(inHours(4), [x]);
    await expect(revise(post, 'Words', inHours(4), '[]')).rejects.toThrow('no_accounts');
    await expect(revise(post, 'Words', inHours(4), targetsOf(randomUUID()))).rejects.toThrow('unknown_account');
    await expect(revise(post, 'Words', inHours(4), targetsOf(x, x))).rejects.toThrow('unknown_account');
    await svc(`update post_targets set status = 'published', published_at = now() where post_id = $1::uuid`, [post]);
    await expect(revise(post, 'Words', inHours(4), targetsOf(x))).rejects.toThrow('post_in_flight');
  });

  it('an account taken off a post can be put back: a fresh row, with the cancelled one kept as history', async () => {
    const post = await newPost(inHours(5), [x, bsky]);
    await revise(post, 'Only X now', inHours(5), targetsOf(x));
    await revise(post, 'Bluesky again', inHours(5), targetsOf(x, bsky));
    const rows = await live(post);
    expect(rows.map((r) => r.account_id).sort()).toEqual([x, bsky].sort());
    expect(rows.every((r) => r.status === 'scheduled')).toBe(true);
    const all = await svc<{ status: string }>(`select status::text from post_targets where post_id = $1::uuid and account_id = $2::uuid order by status`, [post, bsky]);
    expect(all.map((r) => r.status)).toEqual(['cancelled', 'scheduled']);
    // Still only one live row per account: the database refuses a second.
    await expect(svc(`insert into post_targets (post_id, account_id, status, post_type) values ($1::uuid, $2::uuid, 'draft', 'text')`, [post, x])).rejects.toThrow(/post_targets_one_live_per_account/);
  });

  it('adding an account to a post whose time has passed needs a new time', async () => {
    const post = await newPost(inHours(3), [x]);
    await svc(`update posts set scheduled_at = now() - interval '1 hour' where id = $1::uuid`, [post]);
    const past = (await svc<{ at: string }>(`select scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!.at;
    await expect(revise(post, 'Words', new Date(past).toISOString(), targetsOf(x, bsky))).rejects.toThrow('time_in_past');
    // Nothing changed: the failed revision rolled back as a whole.
    expect((await live(post)).map((r) => r.account_id)).toEqual([x]);
  });
});

describe('reschedule_post', () => {
  it('moves the time and keeps the words as they are now', async () => {
    const post = await newPost(inHours(5), [x]);
    await svc(`select update_post($1::uuid, $2::uuid, $3::uuid, 'Edited a moment ago', $4::timestamptz)`, [OWNER, ws, post, inHours(5)]);
    const later = inHours(50);
    await svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [EDITOR, ws, post, later]);
    const p = (await svc<{ c: string; at: string }>(`select base_caption as c, scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!;
    expect(p.c).toBe('Edited a moment ago');
    expect(new Date(p.at).toISOString()).toBe(later);
    // The editor cannot schedule directly, so the moved post waits for approval.
    expect((await live(post)).map((r) => r.status)).toEqual(['pending_approval']);
  });

  it('refuses the past, a viewer, a deleted post and a post that went out', async () => {
    const post = await newPost(inHours(5), [x]);
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, now() - interval '2 hours')`, [OWNER, ws, post])).rejects.toThrow('time_in_past');
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [VIEWER, ws, post, inHours(9)])).rejects.toThrow('not_allowed');
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, post, inHours(9)])).rejects.toThrow('unknown_post');
    const sent = await newPost(inHours(5), [x]);
    await svc(`update post_targets set status = 'published', published_at = now() where post_id = $1::uuid`, [sent]);
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, sent, inHours(9)])).rejects.toThrow('post_in_flight');
  });
});

describe('skip_stale_reminders', () => {
  it('skips only reminders past the cutoff, only where the caller may write, and leaves the rest alone', async () => {
    const stale = await newPost(inHours(5), [x]);
    const fresh = await newPost(inHours(5), [x]);
    const waiting = await newPost(inHours(5), [bsky]);
    await svc(`update post_targets set status = 'awaiting_owner', due_at = now() - interval '3 days' where post_id = $1::uuid`, [stale]);
    await svc(`update post_targets set status = 'awaiting_owner', due_at = now() - interval '3 hours' where post_id = $1::uuid`, [fresh]);
    await svc(`update post_targets set due_at = now() - interval '3 days' where post_id = $1::uuid`, [waiting]); // scheduled, not a reminder
    const run = async (actor: string) => (await svc<{ n: number }>(`select skip_stale_reminders($1::uuid, interval '48 hours') as n`, [actor]))[0]!.n;
    expect(await run(VIEWER)).toBe(0);
    expect(await run(randomUUID())).toBe(0);
    expect(await run(EDITOR)).toBe(1);
    const status = async (post: string) => (await svc<{ s: string }>(`select status::text as s from post_targets where post_id = $1::uuid`, [post]))[0]!.s;
    expect(await status(stale)).toBe('cancelled');
    expect(await status(fresh)).toBe('awaiting_owner');
    expect(await status(waiting)).toBe('scheduled');
    expect((await svc<{ s: string }>(`select status::text as s from posts where id = $1::uuid`, [stale]))[0]!.s).toBe('cancelled');
    expect(await run(EDITOR)).toBe(0);
    await expect(svc(`select skip_stale_reminders($1::uuid, interval '5 minutes')`, [OWNER])).rejects.toThrow('bad_request');
  });
});

describe('delete_post and restore_post', () => {
  it('cancels what is waiting and hides the post; restoring puts it back on the schedule as it was (0021)', async () => {
    const at = inHours(5);
    const post = await newPost(at, [x, bsky]);
    await revise(post, 'First words', at, targetsOf({ accountId: x, caption: 'Short for X' }, bsky));
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, ws, post]);
    const p = (await svc<{ deleted: boolean; status: string }>(`select deleted_at is not null as deleted, status::text from posts where id = $1::uuid`, [post]))[0]!;
    expect(p).toEqual({ deleted: true, status: 'cancelled' });
    expect(await live(post)).toHaveLength(0);
    await expect(svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post])).rejects.toThrow('unknown_post');

    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    const back = (await svc<{ deleted: boolean; status: string; at: string }>(`select deleted_at is not null as deleted, status::text, scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!;
    expect(back.deleted).toBe(false);
    expect(back.status).toBe('scheduled');
    expect(new Date(back.at).toISOString()).toBe(at);
    const rows = await live(post);
    expect(rows.map((r) => r.account_id).sort()).toEqual([x, bsky].sort());
    expect(rows.every((r) => r.status === 'scheduled')).toBe(true);
    expect(rows.find((r) => r.account_id === x)!.caption).toBe('Short for X');
    // The cancelled rows stay as history, and it can be edited again like any scheduled post.
    expect(await svc(`select 1 from post_targets where post_id = $1::uuid and status = 'cancelled'`, [post])).toHaveLength(2);
    await revise(post, 'Edited after the restore', at, targetsOf(x, bsky));

    // Deleted and restored a second time: still one live row per account.
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.account_id).sort()).toEqual([x, bsky].sort());

    // An account taken off the post before a deletion stays off when the post is restored.
    await revise(post, 'Only X now', at, targetsOf(x));
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.account_id)).toEqual([x]);
  });

  it('an account left out of one restore is not brought back by a later one', async () => {
    const post = await newPost(inHours(5), [x, bsky]);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`insert into workspace_holds (workspace_id, blocked_platforms) values ($1::uuid, '{bluesky}')
               on conflict (workspace_id) do update set blocked_platforms = '{bluesky}'`, [ws]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.account_id)).toEqual([x]); // Bluesky is blocked: left out
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`update workspace_holds set blocked_platforms = '{}' where workspace_id = $1::uuid`, [ws]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.account_id)).toEqual([x]); // it was not on the post at this deletion
  });

  it('a post that needed a look comes back as a draft, so it cannot go out before it is fixed', async () => {
    const post = await newPost(inHours(5), [x, bsky]);
    const flagged = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid and account_id = $2::uuid`, [post, x]))[0]!.id;
    await svc(`select engine_update_target($1::uuid, '{"status":"scheduled"}'::jsonb, 'at_risk', $2::jsonb, 'pre-flight: test', 'system', null)`,
      [flagged, JSON.stringify({ lastError: { class: 'user_fixable', code: 'preflight.caption.too_long', message: 'Too long.', action: 'Edit the post to fix it.', affectsAccount: false } })]);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    const rows = await live(post);
    expect(rows.find((r) => r.account_id === x)!.status).toBe('draft');
    expect(rows.find((r) => r.account_id === bsky)!.status).toBe('scheduled');
  });

  it('a restore by an editor waits for approval, a draft comes back a draft, and a post whose time passed comes back with no time', async () => {
    const byEditor = await newPost(inHours(5), [x]);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, byEditor]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, ws, byEditor]);
    expect((await live(byEditor)).map((r) => r.status)).toEqual(['pending_approval']);

    const draft = await newPost(null, [x, bsky]);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, draft]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, draft]);
    expect((await live(draft)).map((r) => r.status)).toEqual(['draft', 'draft']);

    const late = await newPost(inHours(5), [x]);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, late]);
    await svc(`update posts set scheduled_at = now() - interval '2 hours' where id = $1::uuid`, [late]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, late]);
    expect((await live(late)).map((r) => r.status)).toEqual(['draft']);
    expect((await svc<{ at: string | null }>(`select scheduled_at as at from posts where id = $1::uuid`, [late]))[0]!.at).toBeNull();
    await expect(svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [VIEWER, ws, late])).rejects.toThrow(/not_allowed/);
  });

  it('keeps a post with proof, and one that is going out right now', async () => {
    const sent = await newPost(inHours(5), [x]);
    await svc(`update post_targets set status = 'published', published_at = now() where post_id = $1::uuid`, [sent]);
    await expect(svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, sent])).rejects.toThrow('post_has_proof');
    const going = await newPost(inHours(5), [x]);
    await svc(`update post_targets set status = 'publishing' where post_id = $1::uuid`, [going]);
    await expect(svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, going])).rejects.toThrow('post_in_flight');
    await expect(svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [VIEWER, ws, going])).rejects.toThrow('not_allowed');
  });
});

describe('scheduled inside the platform’s own app (0023, 0024)', () => {
  const mark = (target: string, app = 'Instagram', actor = OWNER) =>
    svc<{ ok: boolean }>(`select mark_scheduled_in_app($1::uuid, $2::uuid, $3) as ok`, [actor, target, app]);
  const targetOf = async (post: string, acct: string) =>
    (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid and account_id = $2::uuid and status <> 'cancelled'`, [post, acct]))[0]!.id;

  it('cancels the account here, keeps the app’s name, writes the record, and leaves the other accounts alone', async () => {
    const post = await newPost(inHours(5), [x, threads]);
    const t = await targetOf(post, x);
    expect(await mark(t, '  Meta Business Suite ')).toEqual([{ ok: true }]);
    const row = (await svc<{ status: string; app: string }>(`select status::text, scheduled_in_app as app from post_targets where id = $1::uuid`, [t]))[0]!;
    expect(row).toEqual({ status: 'cancelled', app: 'Meta Business Suite' });
    expect((await live(post)).map((r) => r.account_id)).toEqual([threads]);
    expect(await svc(`select 1 from audit_log where action = 'target.scheduled_in_app' and subject_id = $1::uuid`, [t])).toHaveLength(1);
  });

  it('refuses a viewer, an empty app name, a post with no time, a deleted post, and an account Own Your Post publishes to itself', async () => {
    const post = await newPost(inHours(5), [x]);
    const t = await targetOf(post, x);
    await expect(mark(t, 'Instagram', VIEWER)).rejects.toThrow(/not_allowed/);
    await expect(mark(t, '   ')).rejects.toThrow(/bad_app/);

    const draft = await newPost(null, [x]);
    await expect(mark(await targetOf(draft, x))).rejects.toThrow(/post_has_no_time/);

    const gone = await newPost(inHours(5), [x]);
    const goneTarget = await targetOf(gone, x);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, gone]);
    await expect(mark(goneTarget)).rejects.toThrow(/post_deleted/);

    await svc(`update social_accounts set publish_mode = 'auto', token_ref = 'test' where id = $1::uuid`, [bsky]);
    const auto = await newPost(inHours(5), [bsky]);
    await expect(mark(await targetOf(auto, bsky))).rejects.toThrow(/not_a_reminder_account/);
    await svc(`update social_accounts set publish_mode = 'assisted', token_ref = null where id = $1::uuid`, [bsky]);
  });

  it('a post with an account in another app cannot be edited or moved here; a plain cancellation cannot be relabelled; the label can be taken off (0026)', async () => {
    const at = inHours(5);
    const post = await newPost(at, [x, threads]);
    const t = await targetOf(post, x);
    expect(await mark(t)).toEqual([{ ok: true }]);
    await expect(revise(post, 'New words', at, targetsOf(threads))).rejects.toThrow(/scheduled_in_app/);
    await expect(svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, post, inHours(30)])).rejects.toThrow(/scheduled_in_app/);
    await expect(svc(`select update_post($1::uuid, $2::uuid, $3::uuid, 'Other words', $4::timestamptz)`, [OWNER, ws, post, at])).rejects.toThrow(/scheduled_in_app/);

    // Already cancelled: refused, so a plain cancellation never turns into a claimed schedule.
    const plain = await newPost(inHours(5), [x]);
    const pt = await targetOf(plain, x);
    await svc(`select move_target($1::uuid, 'cancelled', '{}'::jsonb, 'test', $2::uuid)`, [pt, OWNER]);
    await expect(mark(pt)).rejects.toThrow(/not_waiting/);

    // Cancelled in the app: the label comes off, the row stays cancelled, and the post can be edited again.
    await expect(svc(`select clear_scheduled_in_app($1::uuid, $2::uuid, $3::uuid)`, [VIEWER, ws, t])).rejects.toThrow(/not_allowed/);
    await svc(`select clear_scheduled_in_app($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, ws, t]);
    expect((await svc<{ status: string; app: string | null }>(`select status::text, scheduled_in_app as app from post_targets where id = $1::uuid`, [t]))[0]).toEqual({ status: 'cancelled', app: null });
    await expect(svc(`select clear_scheduled_in_app($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, t])).rejects.toThrow(/not_in_app/);
    await revise(post, 'New words', at, targetsOf(threads));
  });

  it('a post waiting for approval with an account in another app cannot be sent back, which would clear its time (0026)', async () => {
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Held', $3::timestamptz, 'America/New_York', $4::jsonb, '{}'::uuid[], false, true) as id`,
      [OWNER, ws, inHours(40), targetsOf(x, threads)]))[0]!.id;
    expect(await mark(await targetOf(post, x))).toEqual([{ ok: true }]);
    await expect(svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, false, 'no')`, [OWNER, ws, post])).rejects.toThrow(/scheduled_in_app/);
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.status)).toEqual(['scheduled']);
  });
});

describe('a post’s photos or video set on their own (0028)', () => {
  const video = async () => {
    const id = randomUUID();
    await svc(`select desk_add_video($1::uuid, $2::uuid, $3::uuid, $4, 'video/mp4', 9000000, 1080, 1920, 16000, $5, 'A kid runs to the mailbox')`,
      [OWNER, ws, id, `ws/${ws}/originals/${id}/clip.mp4`, 'a'.repeat(64)]);
    return id;
  };

  it('records a desk video, and refuses a non-video, an oversized file, a missing description and a path outside its folder', async () => {
    const id = await video();
    expect((await svc<{ mime: string; d: number }>(`select mime, duration_ms as d from media_assets where id = $1::uuid`, [id]))[0]).toEqual({ mime: 'video/mp4', d: 16000 });
    const other = randomUUID();
    const key = `ws/${ws}/originals/${other}/x.mp4`;
    const call = (mime: string, bytes: number, alt: string, k = key) =>
      svc(`select desk_add_video($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, null, null, null, $7, $8)`, [OWNER, ws, other, k, mime, bytes, 'b'.repeat(64), alt]);
    await expect(call('image/png', 1000, 'x')).rejects.toThrow(/not_a_video/);
    await expect(call('video/mp4', 60_000_000, 'x')).rejects.toThrow(/video_too_big/);
    await expect(call('video/mp4', 1000, '  ')).rejects.toThrow(/alt_text_needed/);
    await expect(call('video/mp4', 1000, 'x', `ws/${ws}/originals/${randomUUID()}/x.mp4`)).rejects.toThrow(/bad_key/);
    await expect(call('video/mp4', 1000, 'x', `ws/${ws}/originals/${other}/../../other/x.mp4`)).rejects.toThrow(/bad_key/);
    await expect(svc(`select desk_add_video($1::uuid, $2::uuid, $3::uuid, $4, 'video/mp4', 1000, null, null, null, $5, 'x')`,
      [VIEWER, ws, other, key, 'c'.repeat(64)])).rejects.toThrow(/not_allowed/);
  });

  it('gives a post scheduled in another app its video, without touching anything else', async () => {
    const at = inHours(8);
    const post = await newPost(at, [x]);
    const t = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [post]))[0]!.id;
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Instagram')`, [OWNER, t]);
    const id = await video();
    await svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true)`, [OWNER, ws, post, [id]]);
    expect(await svc<{ asset_id: string }>(`select asset_id from post_media where post_id = $1::uuid`, [post])).toEqual([{ asset_id: id }]);
    const after = (await svc<{ caption: string; at: string }>(`select base_caption as caption, scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!;
    expect(after.caption).toBe('First words');
    expect(new Date(after.at).toISOString()).toBe(at);
    expect((await svc<{ app: string }>(`select scheduled_in_app as app from post_targets where id = $1::uuid`, [t]))[0]!.app).toBe('Instagram');
    await expect(svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true)`, [OWNER, ws, post, [id, await photo()]])).rejects.toThrow(/one_video_alone/);
    await expect(svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true)`, [VIEWER, ws, post, [id]])).rejects.toThrow(/not_allowed/);
  });

  it('refuses a post Own Your Post publishes itself, and one that went out', async () => {
    await svc(`update social_accounts set publish_mode = 'auto', token_ref = 'test' where id = $1::uuid`, [bsky]);
    const auto = await newPost(inHours(5), [bsky]);
    await expect(svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, '{}'::uuid[], true)`, [OWNER, ws, auto])).rejects.toThrow(/posts_itself/);
    await svc(`update social_accounts set publish_mode = 'assisted', token_ref = null where id = $1::uuid`, [bsky]);
    const sent = await newPost(inHours(5), [x]);
    await svc(`update post_targets set status = 'published', published_at = now() where post_id = $1::uuid`, [sent]);
    await expect(svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, '{}'::uuid[], true)`, [OWNER, ws, sent])).rejects.toThrow(/post_in_flight/);
  });
});

describe('a photo or video proposed for posts, put on by one press (0029)', () => {
  const desk = async () => {
    const id = randomUUID();
    await svc(`select desk_add_video($1::uuid, $2::uuid, $3::uuid, $4, 'video/mp4', 9000000, 1080, 1920, 16000, $5, 'Kids run to the mailbox')`,
      [OWNER, ws, id, `ws/${ws}/originals/${id}/clip.mp4`, 'd'.repeat(64)]);
    return id;
  };
  const propose = (asset: string, post: string) =>
    svc(`insert into media_proposals (workspace_id, asset_id, post_id) values ($1::uuid, $2::uuid, $3::uuid)`, [ws, asset, post]);
  const mediaOf = async (post: string) => (await svc<{ asset_id: string }>(`select asset_id from post_media where post_id = $1::uuid`, [post])).map((r) => r.asset_id);

  it('needs the consent tick where the business requires it, then puts it on every post and skips one that went out', async () => {
    await svc(`insert into workspace_holds (workspace_id, require_child_consent) values ($1::uuid, true)
               on conflict (workspace_id) do update set require_child_consent = true`, [ws]);
    const v = await desk();
    const [a, b, sent] = [await newPost(inHours(6), [x]), await newPost(inHours(7), [threads]), await newPost(inHours(8), [x])];
    for (const p of [a, b, sent]) await propose(v, p);
    await svc(`update post_targets set status = 'published', published_at = now() where post_id = $1::uuid`, [sent]);

    const all = [a, b, sent];
    await expect(svc(`select apply_media_proposals($1::uuid, $2::uuid, $3::uuid, $4::uuid[], false)`, [OWNER, ws, v, all])).rejects.toThrow(/child_consent_needed/);
    expect(await mediaOf(a)).toEqual([]);
    expect(await svc(`select 1 from media_proposals where asset_id = $1::uuid`, [v])).toHaveLength(3); // nothing applied, nothing dropped

    await expect(svc(`select apply_media_proposals($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true)`, [VIEWER, ws, v, all])).rejects.toThrow(/not_allowed/);
    const r = (await svc<{ r: { applied: number; skipped: number } }>(`select apply_media_proposals($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true) as r`, [EDITOR, ws, v, all]))[0]!.r;
    expect(r).toEqual({ applied: 2, skipped: 1 });
    expect(await mediaOf(a)).toEqual([v]);
    expect(await mediaOf(b)).toEqual([v]);
    expect(await mediaOf(sent)).toEqual([]);
    expect(await svc(`select 1 from media_proposals where asset_id = $1::uuid`, [v])).toHaveLength(0);
    expect((await svc<{ by: string }>(`select child_consent_by as by from media_assets where id = $1::uuid`, [v]))[0]!.by).toBe(EDITOR);
    await svc(`update workspace_holds set require_child_consent = false where workspace_id = $1::uuid`, [ws]);
  });

  it('touches only the posts shown, and never replaces a photo or video already on a post', async () => {
    const v = await desk();
    const [shown, hidden, taken] = [await newPost(inHours(6), [x]), await newPost(inHours(7), [x]), await newPost(inHours(8), [x])];
    const already = await photo();
    await svc(`select set_post_media($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true)`, [OWNER, ws, taken, [already]]);
    for (const p of [shown, hidden, taken]) await propose(v, p);
    const r = (await svc<{ r: { applied: number; skipped: number } }>(`select apply_media_proposals($1::uuid, $2::uuid, $3::uuid, $4::uuid[], true) as r`, [OWNER, ws, v, [shown, taken]]))[0]!.r;
    expect(r).toEqual({ applied: 1, skipped: 1 });
    expect(await mediaOf(shown)).toEqual([v]);
    expect(await mediaOf(taken)).toEqual([already]);
    expect(await mediaOf(hidden)).toEqual([]);
    expect(await svc(`select 1 from media_proposals where asset_id = $1::uuid and post_id = $2::uuid`, [v, hidden])).toHaveLength(1);
  });

  it('can be dropped without touching any post, and members can read proposals but not write them', async () => {
    const v = await desk();
    const p = await newPost(inHours(6), [x]);
    await propose(v, p);
    expect((await svc<{ n: number }>(`select dismiss_media_proposals($1::uuid, $2::uuid, $3::uuid) as n`, [OWNER, ws, v]))[0]!.n).toBe(1);
    expect(await mediaOf(p)).toEqual([]);
    await expect(asUser(db, OWNER, (tx) => tx.query(`insert into media_proposals (workspace_id, asset_id, post_id) values ('${ws}', '${v}', '${p}')`))).rejects.toThrow(/permission denied|row-level security/);
  });
});

describe('the words of a post scheduled in another app (0030)', () => {
  const targetOf = async (post: string, acct: string) =>
    (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid and account_id = $2::uuid limit 1`, [post, acct]))[0]!.id;
  const words = (actor: string, target: string, text: string) =>
    svc(`select set_in_app_words($1::uuid, $2::uuid, $3::uuid, $4)`, [actor, ws, target, text]);

  it('changes the post\u2019s own words when nothing else goes out from Own Your Post, keeping another app\u2019s words', async () => {
    const post = await newPost(inHours(6), [x, threads]);
    const [tx, tt] = [await targetOf(post, x), await targetOf(post, threads)];
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Instagram')`, [OWNER, tx]);
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Threads')`, [OWNER, tt]);
    await words(EDITOR, tx, '  WARNING: new words  ');
    const p = (await svc<{ c: string; v: number }>(`select base_caption as c, content_version as v from posts where id = $1::uuid`, [post]))[0]!;
    expect(p).toEqual({ c: 'WARNING: new words', v: 2 });
    const own = await svc<{ id: string; caption: string | null; app: string }>(`select id, overrides ->> 'caption' as caption, scheduled_in_app as app from post_targets where post_id = $1::uuid`, [post]);
    expect(own.find((r) => r.id === tx)!.caption).toBeNull();
    expect(own.find((r) => r.id === tt)!.caption).toBe('First words'); // Threads keeps what it had
    expect(own.every((r) => !!r.app)).toBe(true);
    expect(await svc(`select 1 from audit_log where action = 'post.in_app_words' and subject_id = $1::uuid`, [tx])).toHaveLength(1);
  });

  it('changes only that account\u2019s words when another account still goes out from Own Your Post', async () => {
    const post = await newPost(inHours(6), [x, threads]);
    const tt = await targetOf(post, threads);
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Threads')`, [OWNER, tt]);
    await words(OWNER, tt, 'Threads words');
    expect((await svc<{ c: string }>(`select base_caption as c from posts where id = $1::uuid`, [post]))[0]!.c).toBe('First words');
    expect((await svc<{ c: string }>(`select overrides ->> 'caption' as c from post_targets where id = $1::uuid`, [tt]))[0]!.c).toBe('Threads words');
  });

  it('refuses a viewer, empty words, and an account that is not scheduled in an app', async () => {
    const post = await newPost(inHours(6), [x]);
    const t = await targetOf(post, x);
    await expect(words(OWNER, t, 'x')).rejects.toThrow(/not_in_app/);
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Instagram')`, [OWNER, t]);
    await expect(words(VIEWER, t, 'x')).rejects.toThrow(/not_allowed/);
    await expect(words(OWNER, t, '   ')).rejects.toThrow(/empty_caption/);
  });
});

describe('the time of a post scheduled in another app (0031)', () => {
  const targetOf = async (post: string, acct: string) =>
    (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid and account_id = $2::uuid limit 1`, [post, acct]))[0]!.id;
  const move = (actor: string, post: string, at: string) =>
    svc(`select set_in_app_time($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [actor, ws, post, at]);

  it('records the new time for a post whose accounts are all in an app, and refuses the rest', async () => {
    const post = await newPost(inHours(6), [x]);
    await expect(move(OWNER, post, inHours(70))).rejects.toThrow(/not_in_app/);
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Instagram')`, [OWNER, await targetOf(post, x)]);
    const later = inHours(70);
    await move(EDITOR, post, later);
    expect(new Date((await svc<{ at: string }>(`select scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!.at).toISOString()).toBe(later);
    expect(await svc(`select 1 from audit_log where action = 'post.in_app_time' and subject_id = $1::uuid`, [post])).toHaveLength(1);
    await expect(move(OWNER, post, inHours(-3))).rejects.toThrow(/time_in_past/);
    await expect(move(VIEWER, post, inHours(80))).rejects.toThrow(/not_allowed/);

    const mixed = await newPost(inHours(6), [x, threads]);
    await svc(`select mark_scheduled_in_app($1::uuid, $2::uuid, 'Threads')`, [OWNER, await targetOf(mixed, threads)]);
    await expect(move(OWNER, mixed, inHours(70))).rejects.toThrow(/has_live_accounts/);
  });
});

describe('labels, results and photo descriptions', () => {
  it('sets and clears a campaign label', async () => {
    const post = await newPost(null, [x]);
    await svc(`select set_post_label($1::uuid, $2::uuid, $3::uuid, '  Holiday gifts ')`, [EDITOR, ws, post]);
    expect((await svc<{ c: string }>(`select campaign as c from posts where id = $1::uuid`, [post]))[0]!.c).toBe('Holiday gifts');
    await svc(`select set_post_label($1::uuid, $2::uuid, $3::uuid, '')`, [EDITOR, ws, post]);
    expect((await svc<{ c: string | null }>(`select campaign as c from posts where id = $1::uuid`, [post]))[0]!.c).toBeNull();
    await expect(svc(`select set_post_label($1::uuid, $2::uuid, $3::uuid, $4)`, [EDITOR, ws, post, 'x'.repeat(41)])).rejects.toThrow('label_too_long');
  });

  it('records results only for a post that went out, and only whole, known numbers', async () => {
    const post = await newPost(inHours(5), [x]);
    const target = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [post]))[0]!.id;
    const record = (metrics: unknown, actor = EDITOR) =>
      svc(`select record_results($1::uuid, $2::uuid, $3::uuid, $4::jsonb, 'entered by hand')`, [actor, ws, target, JSON.stringify(metrics)]);
    await expect(record({ likes: 3 })).rejects.toThrow('not_published');
    await svc(`update post_targets set status = 'published', published_at = now() where id = $1::uuid`, [target]);
    await record({ likes: 12, views: 340 });
    const rows = await svc<{ metric: string; value: string }>(`select metric, value::text from metrics_snapshots where target_id = $1::uuid order by metric`, [target]);
    expect(rows).toEqual([{ metric: 'likes', value: '12' }, { metric: 'views', value: '340' }]);
    await expect(record({ followers: 3 })).rejects.toThrow('bad_metric');
    await expect(record({ likes: -1 })).rejects.toThrow('bad_number');
    await expect(record({ likes: 1.5 })).rejects.toThrow('bad_number');
    await expect(record({ likes: 'many' })).rejects.toThrow('bad_number');
    await expect(record({})).rejects.toThrow('no_numbers');
    await expect(record({ likes: 1 }, VIEWER)).rejects.toThrow('not_allowed');
  });

  it('saves a photo’s description', async () => {
    const id = await photo();
    await svc(`select set_media_alt($1::uuid, $2::uuid, $3::uuid, ' Pine Hill waving from a mailbox ')`, [EDITOR, ws, id]);
    expect((await svc<{ alt: string }>(`select alt_text as alt from media_assets where id = $1::uuid`, [id]))[0]!.alt).toBe('Pine Hill waving from a mailbox');
    await expect(svc(`select set_media_alt($1::uuid, $2::uuid, $3::uuid, 'x')`, [VIEWER, ws, id])).rejects.toThrow('not_allowed');
    await expect(svc(`select set_media_alt($1::uuid, $2::uuid, $3::uuid, 'x')`, [EDITOR, ws, randomUUID()])).rejects.toThrow('unknown_photo');
  });

  it('members and visitors cannot call any of these directly', async () => {
    const post = await newPost(null, [x]);
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select revise_post($1::uuid, $2::uuid, $3::uuid, 'x', null, '[]'::jsonb)`, [OWNER, ws, post]))).rejects.toThrow(/permission denied/);
    }
  });
});

describe('a post proposed with a time', () => {
  it('waits for approval even from the owner, and one approval schedules it at that time', async () => {
    const at = inHours(30);
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Proposed', $3::timestamptz, 'America/New_York', $4::jsonb, '{}'::uuid[], false, true) as id`,
      [OWNER, ws, at, targetsOf(x, bsky)]))[0]!.id;
    expect((await live(post)).map((r) => r.status)).toEqual(['pending_approval', 'pending_approval']);
    const p = (await svc<{ status: string; at: string }>(`select status::text, scheduled_at as at from posts where id = $1::uuid`, [post]))[0]!;
    expect(p.status).toBe('pending_approval');
    expect(new Date(p.at).toISOString()).toBe(at);
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, post]);
    expect((await live(post)).map((r) => r.status)).toEqual(['scheduled', 'scheduled']);
  });

  it('without a time it is a plain draft, and without the switch the owner still schedules directly', async () => {
    const draft = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'No time', null, 'America/New_York', $3::jsonb, '{}'::uuid[], false, true) as id`,
      [OWNER, ws, targetsOf(x)]))[0]!.id;
    expect((await live(draft)).map((r) => r.status)).toEqual(['draft']);
    const direct = await newPost(inHours(30), [x]);
    expect((await live(direct)).map((r) => r.status)).toEqual(['scheduled']);
  });
});

describe('the read-only feed', () => {
  it('leaves deleted posts out', async () => {
    const hash = 'a'.repeat(64);
    await svc(`insert into feed_keys (label, key_sha256, workspace_ids) values ('t', $1, array[$2::uuid])`, [hash, ws]);
    const post = await newPost(inHours(2), [x]);
    await svc(`update posts set base_caption = 'Feed check' where id = $1::uuid`, [post]);
    const captions = async () => ((await svc<{ f: { posts: { caption: string }[] } }>(
      `select feed_schedule($1, now() - interval '1 day', now() + interval '10 days') as f`, [hash]))[0]!.f.posts.map((p) => p.caption));
    expect(await captions()).toContain('Feed check');
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect(await captions()).not.toContain('Feed check');
  });
});
