// Migration 0053: "Post it yourself" moves an account's post to the owner's turn, which stops the automatic
// send, and never lets the same post go out twice.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;
let auto: string;
let byHand: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const createPost = async (actor: string, at: string | null, account = auto, caption = 'Kiln day: new mugs at noon') =>
  (await svc<{ id: string }>(`select create_post($1, $2, $3, $4, 'America/New_York', $5) as id`,
    [actor, ws, caption, at, JSON.stringify([{ accountId: account, postType: 'text' }])]))[0]!.id;
const targetOf = async (post: string) => (await svc<{ id: string; status: string; gen: number; alerted: string | null }>(
  `select id, status::text as status, attempt_generation as gen, alerted_at as alerted from post_targets where post_id = $1`, [post]))[0]!;
const handOff = (actor: string, target: string, workspace = ws) => svc(`select hand_off_target($1, $2, $3)`, [actor, workspace, target]);
// What the publishing job does once a post is due: the compare-and-set claim, scheduled -> publishing.
const claim = async (target: string, gen: number) =>
  (await svc<{ r: unknown }>(`select engine_claim($1, $2, 'job-token', 60000) as r`, [target, gen]))[0]!.r;
const makeDue = (post: string) => Promise.all([
  svc(`update post_targets set due_at = now() - interval '5 seconds' where post_id = $1`, [post]),
  svc(`update posts set scheduled_at = now() - interval '5 seconds' where id = $1`, [post]),
]);
const sends = async (target: string) => (await svc<{ n: number }>(
  `select count(*)::int as n from state_transitions where target_id = $1 and to_status = 'publishing'`, [target]))[0]!.n;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${OWNER}', 'founder@example.test'), ('${EDITOR}', 'editor@example.test'), ('${STRANGER}', 'stranger@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other', 'UTC', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor')`, [ws, EDITOR]);
  auto = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'pinehillpottery.bsky.social') as id`, [OWNER, ws]))[0]!.id;
  await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, auto]);
  byHand = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('hand_off_target', () => {
  it('stops the automatic send on an account Own Your Post posts to itself', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    const before = await targetOf(post);
    expect(before.status).toBe('scheduled');
    await handOff(OWNER, before.id);
    const after = await targetOf(post);
    expect(after).toMatchObject({ status: 'awaiting_owner', gen: before.gen + 1 });
    expect(after.alerted).not.toBeNull();   // no "your turn" alert: the owner is posting it right now

    // At its time the publishing job finds nothing to send, for the old generation or the new one.
    await makeDue(post);
    expect(await claim(after.id, before.gen)).toBeNull();
    expect(await claim(after.id, after.gen)).toBeNull();
    expect(await svc(`select engine_hand_due_to_owner()`)).toBeTruthy();
    expect((await targetOf(post)).status).toBe('awaiting_owner');
    expect(await sends(after.id)).toBe(0);
  });

  it('refuses once the publishing job has already claimed it, so the post is never handed off mid-send', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    await makeDue(post);
    const t = await targetOf(post);
    expect(await claim(t.id, t.gen)).not.toBeNull();
    await expect(handOff(OWNER, t.id)).rejects.toThrow(/post_in_flight/);
    expect((await targetOf(post)).status).toBe('publishing');
    expect(await sends(t.id)).toBe(1);
  });

  it("is harmless to press twice, and works on a hand-posted account's scheduled post too", async () => {
    const post = await createPost(OWNER, inMinutes(60), byHand);
    const t = await targetOf(post);
    await handOff(OWNER, t.id);
    await handOff(EDITOR, t.id);
    expect(await targetOf(post)).toMatchObject({ status: 'awaiting_owner', gen: t.gen + 1 });
  });

  it('keeps the approval rule: nothing waiting for approval, and a draft only for someone who schedules directly', async () => {
    const waiting = await createPost(EDITOR, inMinutes(60));
    const w = await targetOf(waiting);
    expect(w.status).toBe('pending_approval');
    await expect(handOff(OWNER, w.id)).rejects.toThrow(/needs_approval/);
    await expect(handOff(EDITOR, w.id)).rejects.toThrow(/needs_approval/);
    const v = (await svc<{ v: number }>(`select content_version as v from posts where id = $1`, [waiting]))[0]!.v;
    await svc(`select decide_post($1, $2, $3, $4, true, null)`, [OWNER, ws, waiting, v]);
    await handOff(EDITOR, w.id);   // approved and on the schedule: the editor may post it
    expect((await targetOf(waiting)).status).toBe('awaiting_owner');

    const draft = await createPost(EDITOR, null);
    const d = await targetOf(draft);
    expect(d.status).toBe('draft');
    await expect(handOff(EDITOR, d.id)).rejects.toThrow(/needs_approval/);
    await handOff(OWNER, d.id);
    expect((await targetOf(draft)).status).toBe('awaiting_owner');
    const at = (await svc<{ t: string | null }>(`select scheduled_at as t from posts where id = $1`, [draft]))[0]!.t;
    expect(at).not.toBeNull();   // posted now, so it shows on today's calendar
  });

  it('refuses blanks, strangers, another business, and posts that went out or were cancelled', async () => {
    const blank = await createPost(OWNER, null, auto, 'Open studio on [Fill in: day]');
    await expect(handOff(OWNER, (await targetOf(blank)).id)).rejects.toThrow(/has_blanks/);
    const post = await createPost(OWNER, inMinutes(60));
    const t = await targetOf(post);
    await expect(handOff(STRANGER, t.id)).rejects.toThrow(/not_allowed/);
    await expect(handOff(STRANGER, t.id, other)).rejects.toThrow(/unknown_target/);
    await svc(`update post_targets set status = 'published' where id = $1`, [t.id]);
    await expect(handOff(OWNER, t.id)).rejects.toThrow(/already_posted/);
    const gone = await createPost(OWNER, inMinutes(60));
    await svc(`update post_targets set status = 'cancelled' where post_id = $1`, [gone]);
    await expect(handOff(OWNER, (await targetOf(gone)).id)).rejects.toThrow(/post_cancelled/);
  });

  it('sticks when the post moves to a new time: at that time it is the owner\'s turn again, never sent', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    const t = await targetOf(post);
    await handOff(OWNER, t.id);
    await svc(`select reschedule_post($1, $2, $3, $4)`, [OWNER, ws, post, inMinutes(120)]);
    const moved = await targetOf(post);
    expect(moved.status).toBe('scheduled');
    expect((await svc<{ b: boolean }>(`select by_hand_at is not null as b from post_targets where id = $1`, [t.id]))[0]!.b).toBe(true);
    expect((await svc<{ r: { by_hand: boolean } }>(`select engine_get_target($1) as r`, [t.id]))[0]!.r.by_hand).toBe(true);   // the publisher sees it

    await makeDue(post);
    expect(await claim(t.id, moved.gen)).toBeNull();   // the row guard refuses the send
    await svc(`select engine_hand_due_to_owner()`);
    expect((await targetOf(post)).status).toBe('awaiting_owner');
    const turn = await svc(`select 1 from alerts where target_id = $1 and code = 'assisted.your_turn' and resolved_at is null`, [t.id]);
    expect(turn).toHaveLength(1);
    expect(await sends(t.id)).toBe(0);
  });

  it('only the service role may call it', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    const t = await targetOf(post);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select hand_off_target($1, $2, $3)`, [OWNER, ws, t.id]))).rejects.toThrow(/permission denied/);
    expect((await targetOf(post)).status).toBe('scheduled');
  });
});

describe('resume_auto_target ("Post automatically again")', () => {
  const resume = (actor: string, target: string, gen: number) => svc(`select resume_auto_target($1, $2, $3, $4)`, [actor, ws, target, gen]);
  const byHandAt = async (target: string) =>
    (await svc<{ b: boolean }>(`select by_hand_at is not null as b from post_targets where id = $1`, [target]))[0]!.b;

  it('puts a handed-off post back on the schedule, checking the attempt number the page showed', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    const t = await targetOf(post);
    await handOff(OWNER, t.id);
    const handed = await targetOf(post);
    await expect(resume(OWNER, t.id, t.gen)).rejects.toThrow(/post_changed/);   // an old page
    await expect(resume(EDITOR, t.id, handed.gen)).rejects.toThrow(/not_allowed/);
    await resume(OWNER, t.id, handed.gen);
    const back = await targetOf(post);
    expect(back).toMatchObject({ status: 'scheduled', gen: handed.gen + 1 });
    expect(await byHandAt(t.id)).toBe(false);
    await makeDue(post);
    expect(await claim(t.id, back.gen)).not.toBeNull();   // automatic again
    expect(await sends(t.id)).toBe(1);
  });

  it('clears the choice on a post that was moved and is scheduled again', async () => {
    const post = await createPost(OWNER, inMinutes(60));
    const t = await targetOf(post);
    await handOff(OWNER, t.id);
    await svc(`select reschedule_post($1, $2, $3, $4)`, [OWNER, ws, post, inMinutes(90)]);
    await svc(`update post_targets set preflight_at = now() where id = $1`, [t.id]);   // checked while hand-posted
    const moved = await targetOf(post);
    await resume(OWNER, t.id, moved.gen);
    expect((await svc<{ p: string | null }>(`select preflight_at as p from post_targets where id = $1`, [t.id]))[0]!.p).toBeNull();
    expect(await targetOf(post)).toMatchObject({ status: 'scheduled', gen: moved.gen + 1 });   // a run that read the hand-off is now stale
    expect(await byHandAt(t.id)).toBe(false);
  });

  it('refuses a post whose time has passed, one marked posted, and a hand-posted account', async () => {
    const late = await createPost(OWNER, inMinutes(60));
    const l = await targetOf(late);
    await handOff(OWNER, l.id);
    await makeDue(late);
    await expect(resume(OWNER, l.id, (await targetOf(late)).gen)).rejects.toThrow(/time_in_past/);
    expect((await targetOf(late)).status).toBe('awaiting_owner');

    const done = await createPost(OWNER, inMinutes(60));
    const d = await targetOf(done);
    await handOff(OWNER, d.id);
    await svc(`update post_targets set status = 'published' where id = $1`, [d.id]);
    await expect(resume(OWNER, d.id, (await targetOf(done)).gen)).rejects.toThrow(/already_posted/);

    const x = await createPost(OWNER, inMinutes(60), byHand);
    const xt = await targetOf(x);
    await handOff(OWNER, xt.id);
    await expect(resume(OWNER, xt.id, (await targetOf(x)).gen)).rejects.toThrow(/hand_posted_account/);
  });
});
