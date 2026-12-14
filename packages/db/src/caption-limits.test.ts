// Migration 0054: each account's own caption limit, and threads saved on a post's targets.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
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
const overridesOf = async (post: string) =>
  (await svc<{ overrides: Record<string, unknown> }>(`select overrides from post_targets where post_id = $1 order by account_id`, [post])).map((r) => r.overrides);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor')`, [ws, EDITOR]);
});
afterAll(async () => db.close());

describe('set_account_caption_max', () => {
  it('lets an owner set and clear the limit, records it, and the engine and API see it', async () => {
    const x = await addAccount('x', 'pinehillpots');
    await svc(`select set_account_caption_max($1, $2, $3, 25000)`, [OWNER, ws, x]);
    expect((await svc<{ a: { captionMax: number } }>(`select engine_get_account($1) as a`, [x]))[0]!.a.captionMax).toBe(25000);
    expect(await svc(`select action, after from audit_log where subject_id = $1 and action = 'account.caption_max'`, [x]))
      .toEqual([{ action: 'account.caption_max', after: { caption_max: 25000 } }]);
    await svc(`select set_account_caption_max($1, $2, $3, null)`, [OWNER, ws, x]);
    expect((await svc<{ a: { captionMax: number | null } }>(`select engine_get_account($1) as a`, [x]))[0]!.a.captionMax).toBeNull();
  });

  it('uses the detected limit when nobody set one, and the owner’s over it', async () => {
    const m = await addAccount('mastodon', 'pinehill@social.example');
    await svc(`select set_account_caption_detected($1, 5000)`, [m]);
    expect((await svc<{ a: { captionMax: number } }>(`select engine_get_account($1) as a`, [m]))[0]!.a.captionMax).toBe(5000);
    await svc(`select set_account_caption_max($1, $2, $3, 800)`, [OWNER, ws, m]);
    expect((await svc<{ a: { captionMax: number } }>(`select engine_get_account($1) as a`, [m]))[0]!.a.captionMax).toBe(800);
  });

  it('refuses editors, bad limits and signed-in clients; signed-in users can read the columns', async () => {
    const x = await addAccount('x', 'pinehill_two');
    await expect(svc(`select set_account_caption_max($1, $2, $3, 25000)`, [EDITOR, ws, x])).rejects.toThrow(/not_allowed/);
    await expect(svc(`select set_account_caption_max($1, $2, $3, 0)`, [OWNER, ws, x])).rejects.toThrow(/bad_limit/);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select set_account_caption_max($1, $2, $3, 1)`, [OWNER, ws, x]))).rejects.toThrow(/permission denied/);
    const rows = await asUser(db, OWNER, async (tx) => (await tx.query(`select caption_max, caption_max_detected from social_accounts where id = $1`, [x])).rows);
    expect(rows).toEqual([{ caption_max: null, caption_max_detected: null }]);
  });
});

describe('set_thread_parts', () => {
  it('saves parts on the accounts named and clears them on the rest', async () => {
    const bsky = await addAccount('bluesky', 'pinehill.bsky.social');
    const x = await addAccount('x', 'pinehill_three');
    const post = await createPost([{ accountId: bsky, postType: 'text' }, { accountId: x, postType: 'text' }]);
    await svc(`select set_thread_parts($1, $2, $3, $4)`, [EDITOR, ws, post, JSON.stringify({ [bsky]: ['One.', 'Two.'], [x]: ['A.', 'B.', 'C.'] })]);
    const parts = (await overridesOf(post)).map((o) => o.parts).sort();
    expect(parts).toEqual([['A.', 'B.', 'C.'], ['One.', 'Two.']].sort());
    await svc(`select set_thread_parts($1, $2, $3, $4)`, [EDITOR, ws, post, JSON.stringify({ [x]: ['A.', 'B.'] })]);
    expect((await overridesOf(post)).map((o) => o.parts ?? null).sort()).toEqual([['A.', 'B.'], null].sort());
  });

  it('refuses platforms without threads, bad parts, and posts already going out', async () => {
    const li = await addAccount('instagram', 'pinehillpottery');
    const bsky = await addAccount('bluesky', 'pinehill2.bsky.social');
    const post = await createPost([{ accountId: li, postType: 'text' }]);
    await expect(svc(`select set_thread_parts($1, $2, $3, $4)`, [OWNER, ws, post, JSON.stringify({ [li]: ['a', 'b'] })])).rejects.toThrow(/thread_unsupported/);
    const other = await createPost([{ accountId: bsky, postType: 'text' }]);
    await expect(svc(`select set_thread_parts($1, $2, $3, $4)`, [OWNER, ws, other, JSON.stringify({ [bsky]: ['only one'] })])).rejects.toThrow(/bad_parts/);
    await expect(svc(`select set_thread_parts($1, $2, $3, $4)`, [OWNER, ws, other, JSON.stringify({ [bsky]: ['a', ' '] })])).rejects.toThrow(/bad_parts/);
    await svc(`update post_targets set status = 'publishing' where post_id = $1`, [other]);
    await expect(svc(`select set_thread_parts($1, $2, $3, $4)`, [OWNER, ws, other, JSON.stringify({ [bsky]: ['a', 'b'] })])).rejects.toThrow(/post_in_flight/);
  });
});

describe('create_post_with_threads and revise_post_with_threads', () => {
  it('save the post and its thread together, and an edit without a thread goes back to one post', async () => {
    const bsky = await addAccount('bluesky', 'pinehill4.bsky.social');
    const targets = JSON.stringify([{ accountId: bsky, postType: 'text' }]);
    const [{ id: post }] = await svc<{ id: string }>(`select create_post_with_threads($1, $2, 'Long words', null, 'UTC', $3, '{}', false, $4) as id`,
      [OWNER, ws, targets, JSON.stringify({ [bsky]: ['Long', 'words'] })]) as [{ id: string }];
    expect((await overridesOf(post))[0]!.parts).toEqual(['Long', 'words']);
    await svc(`select revise_post_with_threads($1, $2, $3, 'Short', null, $4, '{}', false, '{}')`, [OWNER, ws, post, targets]);
    expect((await overridesOf(post))[0]!.parts).toBeUndefined();
  });

  it('refuses to edit a thread that has started going out, and keeps its progress (0055)', async () => {
    const bsky = await addAccount('bluesky', 'pinehill5.bsky.social');
    const targets = JSON.stringify([{ accountId: bsky, postType: 'text' }]);
    const [{ id: post }] = await svc<{ id: string }>(`select create_post_with_threads($1, $2, 'Long words', null, 'UTC', $3, '{}', false, $4) as id`,
      [OWNER, ws, targets, JSON.stringify({ [bsky]: ['Long', 'words'] })]) as [{ id: string }];
    const [{ id }] = await svc<{ id: string }>(`select id from post_targets where post_id = $1`, [post]) as [{ id: string }];
    // Part 1 went out, part 2 failed, and the post waits for its retry.
    await svc(`update post_targets set status = 'publishing' where id = $1`, [id]);
    await svc(`select engine_thread_progress($1, 0, $2)`, [id, JSON.stringify([{ id: 'at://one' }])]);
    await svc(`update post_targets set status = 'scheduled' where id = $1`, [id]);
    await expect(svc(`select revise_post_with_threads($1, $2, $3, 'Other words', null, $4, '{}', false, $5)`,
      [OWNER, ws, post, targets, JSON.stringify({ [bsky]: ['Other', 'words'] })])).rejects.toThrow(/post_in_flight/);
    expect((await overridesOf(post))[0]).toMatchObject({ parts: ['Long', 'words'], threadPosted: [{ id: 'at://one' }] });
    // Nor can the owner take it over and start again from part 1: Own Your Post finishes it.
    await expect(svc(`select hand_off_target($1, $2, $3)`, [OWNER, ws, id])).rejects.toThrow(/thread_started/);
    expect((await svc<{ status: string; by_hand_at: string | null }>(`select status, by_hand_at from post_targets where id = $1`, [id])))
      .toEqual([{ status: 'scheduled', by_hand_at: null }]);
  });

  it('saves nothing when the thread is refused', async () => {
    const ig = await addAccount('instagram', 'pinehill_ig');
    const before = (await svc<{ n: number }>(`select count(*)::int as n from posts`))[0]!.n;
    await expect(svc(`select create_post_with_threads($1, $2, 'Words', null, 'UTC', $3, '{}', false, $4)`,
      [OWNER, ws, JSON.stringify([{ accountId: ig, postType: 'text' }]), JSON.stringify({ [ig]: ['a', 'b'] })])).rejects.toThrow(/thread_unsupported/);
    expect((await svc<{ n: number }>(`select count(*)::int as n from posts`))[0]!.n).toBe(before);
  });
});

describe('engine_thread_progress', () => {
  it('records parts only for the live attempt', async () => {
    const bsky = await addAccount('bluesky', 'pinehill3.bsky.social');
    const post = await createPost([{ accountId: bsky, postType: 'text' }]);
    const [{ id }] = await svc<{ id: string }>(`select id from post_targets where post_id = $1`, [post]) as [{ id: string }];
    const posted = JSON.stringify([{ id: 'at://one' }]);
    expect((await svc<{ ok: boolean }>(`select engine_thread_progress($1, 0, $2) as ok`, [id, posted]))[0]!.ok).toBe(false); // not publishing
    await svc(`update post_targets set status = 'publishing' where id = $1`, [id]);
    expect((await svc<{ ok: boolean }>(`select engine_thread_progress($1, 1, $2) as ok`, [id, posted]))[0]!.ok).toBe(false); // old generation
    expect((await svc<{ ok: boolean }>(`select engine_thread_progress($1, 0, $2) as ok`, [id, posted]))[0]!.ok).toBe(true);
    expect((await overridesOf(post))[0]!.threadPosted).toEqual([{ id: 'at://one' }]);
  });
});
