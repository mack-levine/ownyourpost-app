// Migration 0022: a business's place among its organization's businesses, the same for everyone.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const OTHER = randomUUID();
let db: TestDb;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${OTHER}', 'other@example.test')`);
});
afterAll(async () => db.close());

describe('workspace_order', () => {
  it('counts the businesses made before it in the same organization, whoever asks and whatever is asked about', async () => {
    const first = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'First', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
    const org = (await svc<{ org_id: string }>(`select org_id from workspaces where id = $1::uuid`, [first]))[0]!.org_id;
    const second = (await svc<{ id: string }>(`select create_workspace($1, $2::uuid, null, 'Second', 'America/New_York', null) as id`, [OWNER, org]))[0]!.id;
    const third = (await svc<{ id: string }>(`select create_workspace($1, $2::uuid, null, 'Third', 'America/New_York', null) as id`, [OWNER, org]))[0]!.id;
    // The three are made in one test run; give them distinct times so the order is the order made.
    await svc(`update workspaces set created_at = now() - interval '3 days' where id = $1::uuid`, [first]);
    await svc(`update workspaces set created_at = now() - interval '2 days' where id = $1::uuid`, [second]);
    await svc(`update workspaces set created_at = now() - interval '1 day' where id = $1::uuid`, [third]);
    const elsewhere = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Elsewhere', 'America/New_York', null) as id`, [OTHER]))[0]!.id;

    const all = await svc<{ id: string; place: number }>(`select id, place from workspace_order($1::uuid[])`, [[first, second, third, elsewhere]]);
    expect(Object.fromEntries(all.map((r) => [r.id, r.place]))).toEqual({ [first]: 0, [second]: 1, [third]: 2, [elsewhere]: 0 });

    // Asked about the third alone, as for a teammate who belongs only to it: still its place in the organization.
    expect(await svc<{ place: number }>(`select place from workspace_order($1::uuid[])`, [[third]])).toEqual([{ place: 2 }]);
  });

  it('is closed to the browser', async () => {
    await expect(asUser(db, OWNER, (tx) => tx.query(`select * from workspace_order('{}'::uuid[])`))).rejects.toThrow(/permission denied/);
  });
});
