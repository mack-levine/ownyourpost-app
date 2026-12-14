// Migration 0057: a published post marked as removed from its platform, and deleting a post whose published
// targets have all been removed.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
let db: TestDb;
let ws: string;
let other: string;
let x: string;
let bsky: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const newPost = async (accounts: string[]) =>
  (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Kiln day', $3::timestamptz, 'America/New_York', $4::jsonb, '{}'::uuid[], true) as id`,
    [OWNER, ws, inHours(5), JSON.stringify(accounts.map((accountId) => ({ accountId })))]))[0]!.id;
const targetOf = async (post: string, acct: string) =>
  (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid and account_id = $2::uuid and status <> 'cancelled'`, [post, acct]))[0]!.id;
const publish = (target: string) =>
  svc(`update post_targets set status = 'published', published_at = now(), platform_post_id = 'p-1', permalink = 'https://example.test/p-1' where id = $1::uuid`, [target]);
const mark = (actor: string, workspace: string, target: string) =>
  svc(`select mark_target_removed($1::uuid, $2::uuid, $3::uuid)`, [actor, workspace, target]);
const row = async (target: string) =>
  (await svc<{ status: string; removed: boolean; permalink: string | null }>(
    `select status::text, removed_at is not null as removed, permalink from post_targets where id = $1::uuid`, [target]))[0]!;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${ADMIN}', 'admin@example.test'), ('${EDITOR}', 'editor@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Sample Bakery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Sample Florist', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'admin')`, [OWNER, ws, ADMIN]);
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'editor')`, [OWNER, ws, EDITOR]);
  x = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'samplebakery') as id`, [OWNER, ws]))[0]!.id;
  bsky = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'samplebakery.bsky.social') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('mark_target_removed', () => {
  it('records the removal once, keeps the published record, and writes the audit row', async () => {
    const post = await newPost([x]);
    const t = await targetOf(post, x);
    await publish(t);
    await mark(ADMIN, ws, t);
    await mark(OWNER, ws, t); // twice changes nothing
    expect(await row(t)).toEqual({ status: 'published', removed: true, permalink: 'https://example.test/p-1' });
    expect(await svc(`select actor_id, before, after from audit_log where subject_id = $1::uuid and action = 'post.remove_from_platform'`, [t]))
      .toEqual([{ actor_id: ADMIN, before: { platform_post_id: 'p-1', permalink: 'https://example.test/p-1' }, after: { removed: true } }]);
  });

  it('refuses a target not published, another business, an editor, and signed-in clients', async () => {
    const post = await newPost([x]);
    const t = await targetOf(post, x);
    await expect(mark(OWNER, ws, t)).rejects.toThrow(/not_published/);
    await publish(t);
    await expect(mark(OWNER, other, t)).rejects.toThrow(/unknown_target/);
    await expect(mark(EDITOR, ws, t)).rejects.toThrow(/not_allowed/);
    await expect(mark(OWNER, ws, randomUUID())).rejects.toThrow(/unknown_target/);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select mark_target_removed($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, t]))).rejects.toThrow(/permission denied/);
    expect((await row(t)).removed).toBe(false);
  });
});

describe('delete_post after removal (0057)', () => {
  it('keeps a post while any published target is still up, deletes it once all are removed, and cancels only the rest', async () => {
    const post = await newPost([x, bsky]);
    const tx = await targetOf(post, x);
    const tb = await targetOf(post, bsky);
    await publish(tx);
    await expect(svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post])).rejects.toThrow('post_has_proof');
    await mark(OWNER, ws, tx);
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    expect((await svc<{ gone: boolean }>(`select deleted_at is not null as gone from posts where id = $1::uuid`, [post]))[0]!.gone).toBe(true);
    expect(await row(tx)).toMatchObject({ status: 'published', removed: true });
    expect((await row(tb)).status).toBe('cancelled');
  });
});
