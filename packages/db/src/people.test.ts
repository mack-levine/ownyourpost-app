// Migration 0071: the People list, and the engine reading each person's handle for an account's platform.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const save = async (actor: string, name: string, handles: unknown, id: string | null = null, workspace = ws) =>
  (await svc<{ id: string }>(`select save_person($1, $2, $3, $4, $5) as id`, [actor, workspace, id, name, JSON.stringify(handles)]))[0]!.id;
const addAccount = async (platform: string, handle: string) =>
  (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3, $4) as id`, [OWNER, ws, platform, handle]))[0]!.id;
const peopleOf = async (account: string) =>
  (await svc<{ a: { people: unknown } }>(`select engine_get_account($1) as a`, [account]))[0]!.a.people;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'o@example.test'), ('${EDITOR}', 'e@example.test'), ('${VIEWER}', 'v@example.test'), ('${STRANGER}', 's@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other Shop', 'America/New_York', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor'), ($1, $3, 'viewer')`, [ws, EDITOR, VIEWER]);
});
afterAll(async () => db.close());

describe('save_person / delete_person', () => {
  it('adds and changes a person, tidies the name, drops empty handles and records it', async () => {
    const id = await save(EDITOR, '  Jane   Doe ', { x: 'janedoe', instagram: '', bluesky: 'jane.bsky.social' });
    expect(await svc(`select name, handles from people where id = $1`, [id])).toEqual([{ name: 'Jane Doe', handles: { x: 'janedoe', bluesky: 'jane.bsky.social' } }]);
    await save(OWNER, 'Jane Doe', { x: 'jane_new' }, id);
    expect(await svc(`select handles from people where id = $1`, [id])).toEqual([{ handles: { x: 'jane_new' } }]);
    expect((await svc(`select action from audit_log where subject_id = $1 order by id`, [id])).map((r) => r.action)).toEqual(['person.save', 'person.save']);
    await svc(`select delete_person($1, $2, $3)`, [EDITOR, ws, id]);
    expect(await svc(`select id from people where id = $1`, [id])).toEqual([]);
  });

  it('refuses viewers, outsiders, bad names, unknown platforms, duplicate names and signed-in clients', async () => {
    await expect(save(VIEWER, 'Sam', {})).rejects.toThrow(/not_allowed/);
    await expect(save(STRANGER, 'Sam', {})).rejects.toThrow(/not_allowed/);
    await expect(save(OWNER, 'Sam [x]', {})).rejects.toThrow(/bad_name/);
    await expect(save(OWNER, '   ', {})).rejects.toThrow(/bad_name/);
    await expect(save(OWNER, 'Sam', { facebook_page: 'sam' })).rejects.toThrow(/bad_handles/);
    await expect(save(OWNER, 'Sam', { x: 5 })).rejects.toThrow(/bad_handles/);
    await expect(save(OWNER, 'Sam', ['x'])).rejects.toThrow(/bad_handles/);
    await save(OWNER, 'Sam', {});
    await expect(save(EDITOR, 'sam', {})).rejects.toThrow(/person_exists/);
    await expect(save(OWNER, 'Sam', {}, randomUUID())).rejects.toThrow(/unknown_person/);
    await expect(svc(`select delete_person($1, $2, $3)`, [OWNER, ws, randomUUID()])).rejects.toThrow(/unknown_person/);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select save_person($1, $2, null, 'Al', '{}')`, [OWNER, ws]))).rejects.toThrow(/permission denied/);
    // The same name is fine in another business.
    await save(STRANGER, 'Sam', {}, null, other);
  });

  it('lets members read their own business’s list only', async () => {
    await save(OWNER, 'Rita', { x: 'rita' });
    const mine = await asUser(db, VIEWER, async (tx) => (await tx.query<{ name: string }>(`select name from people order by name`)).rows);
    expect(mine.map((r) => r.name)).toEqual(['Rita', 'Sam']);
    const theirs = await asUser(db, STRANGER, async (tx) => (await tx.query<{ name: string }>(`select name from people`)).rows);
    expect(theirs.map((r) => r.name)).toEqual(['Sam']);
    await expect(asUser(db, OWNER, (tx) => tx.query(`insert into people (workspace_id, name) values ($1, 'Zed')`, [ws]))).rejects.toThrow(/permission denied/);
  });
});

describe('engine_get_account people', () => {
  it('lists each person with a handle on the account’s platform', async () => {
    const x = await addAccount('x', 'pinehillpots');
    const bsky = await addAccount('bluesky', 'pinehill.bsky.social');
    const li = await addAccount('linkedin', 'pinehill');
    await save(OWNER, 'Bo', { x: 'bo_x', bluesky: 'bo.bsky.social' });
    expect(await peopleOf(x)).toEqual([{ name: 'Bo', handle: 'bo_x' }, { name: 'Rita', handle: 'rita' }]);
    expect(await peopleOf(bsky)).toEqual([{ name: 'Bo', handle: 'bo.bsky.social' }]);
    expect(await peopleOf(li)).toEqual([]);
  });
});

describe('engine_sent_words', () => {
  it('records the words only on the attempt that is publishing', async () => {
    const x = await addAccount('x', 'pinehill_sw');
    const post = (await svc<{ id: string }>(`select create_post($1, $2, 'Hi @[Bo]', null, 'America/New_York', $3) as id`,
      [OWNER, ws, JSON.stringify([{ accountId: x }])]))[0]!.id;
    const t = (await svc<{ id: string; g: number }>(`select id, attempt_generation as g from post_targets where post_id = $1`, [post]))[0]!;
    const words = JSON.stringify({ generation: t.g, caption: 'Hi @bo_x' });
    expect((await svc<{ ok: boolean }>(`select engine_sent_words($1, $2, $3) as ok`, [t.id, t.g, words]))[0]!.ok).toBe(false);
    await svc(`update post_targets set status = 'publishing' where id = $1`, [t.id]);
    expect((await svc<{ ok: boolean }>(`select engine_sent_words($1, $2, $3) as ok`, [t.id, t.g + 1, words]))[0]!.ok).toBe(false);
    expect((await svc<{ ok: boolean }>(`select engine_sent_words($1, $2, $3) as ok`, [t.id, t.g, words]))[0]!.ok).toBe(true);
    expect((await svc<{ o: { sentWords: unknown } }>(`select overrides as o from post_targets where id = $1`, [t.id]))[0]!.o.sentWords)
      .toEqual({ generation: t.g, caption: 'Hi @bo_x' });
    await expect(svc(`select engine_sent_words($1, $2, '{}')`, [t.id, t.g])).rejects.toThrow(/caption/);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select engine_sent_words($1, $2, $3)`, [t.id, t.g, words]))).rejects.toThrow(/permission denied/);
  });
});
