// Migration 0056: accounts marked "On for new posts".
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
let db: TestDb;
let ws: string;
let other: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const addAccount = async (workspace: string, platform: string, handle: string) =>
  (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3, $4) as id`, [OWNER, workspace, platform, handle]))[0]!.id;
const isOn = async (id: string) =>
  (await svc<{ on: boolean }>(`select crosspost_default as on from social_accounts where id = $1`, [id]))[0]!.on;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Sample Bakery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Sample Florist', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor')`, [ws, EDITOR]);
});
afterAll(async () => db.close());

describe('set_account_crosspost_default', () => {
  it('starts off, lets an owner turn it on and off, and records each change', async () => {
    const a = await addAccount(ws, 'bluesky', 'samplebakery.bsky.social');
    expect(await isOn(a)).toBe(false);
    await svc(`select set_account_crosspost_default($1, $2, $3, true)`, [OWNER, ws, a]);
    expect(await isOn(a)).toBe(true);
    await svc(`select set_account_crosspost_default($1, $2, $3, false)`, [OWNER, ws, a]);
    expect(await isOn(a)).toBe(false);
    expect(await svc(`select before, after from audit_log where subject_id = $1 and action = 'account.crosspost_default' order by id`, [a]))
      .toEqual([
        { before: { crosspost_default: false }, after: { crosspost_default: true } },
        { before: { crosspost_default: true }, after: { crosspost_default: false } },
      ]);
  });

  it('refuses editors, another business, removed accounts and signed-in clients; signed-in users can read it', async () => {
    const a = await addAccount(ws, 'mastodon', 'samplebakery@social.example');
    await expect(svc(`select set_account_crosspost_default($1, $2, $3, true)`, [EDITOR, ws, a])).rejects.toThrow(/not_allowed/);
    await expect(svc(`select set_account_crosspost_default($1, $2, $3, true)`, [OWNER, other, a])).rejects.toThrow(/unknown_account/);
    await expect(svc(`select set_account_crosspost_default($1, $2, $3, null)`, [OWNER, ws, a])).rejects.toThrow(/bad_value/);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select set_account_crosspost_default($1, $2, $3, true)`, [OWNER, ws, a]))).rejects.toThrow(/permission denied/);
    expect(await isOn(a)).toBe(false);
    const rows = await asUser(db, OWNER, async (tx) => (await tx.query(`select crosspost_default from social_accounts where id = $1`, [a])).rows);
    expect(rows).toEqual([{ crosspost_default: false }]);
    await svc(`update social_accounts set removed_at = now() where id = $1`, [a]);
    await expect(svc(`select set_account_crosspost_default($1, $2, $3, true)`, [OWNER, ws, a])).rejects.toThrow(/unknown_account/);
  });
});
