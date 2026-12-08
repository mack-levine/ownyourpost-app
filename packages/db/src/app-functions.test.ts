import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const A = randomUUID();
const B = randomUUID();
const E = randomUUID();
let db: TestDb;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}

async function createWs(user: string, org: string | null, orgName: string | null, name: string) {
  const [row] = await svc<{ id: string }>(
    `select create_workspace($1, $2, $3, $4, 'America/New_York', null) as id`,
    [user, org, orgName, name],
  );
  return row!.id;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${A}', 'founder@example.test'), ('${B}', 'other@example.test'), ('${E}', 'editor@example.test')`);
});
afterAll(async () => db.close());

describe('create_workspace', () => {
  let ws: string;
  let org: string;

  it('creates org, owner membership, holds, brand profile and audit rows in one call', async () => {
    ws = await createWs(A, null, 'Founder Co', "Pine Hill Pottery");
    const [w] = await svc<{ org_id: string }>(`select org_id from workspaces where id = $1`, [ws]);
    org = w!.org_id;
    expect(await svc(`select role from memberships where workspace_id = $1 and user_id = $2`, [ws, A])).toEqual([{ role: 'owner' }]);
    expect(await svc(`select 1 from workspace_holds where workspace_id = $1`, [ws])).toHaveLength(1);
    expect(await svc(`select 1 from brand_profiles where workspace_id = $1`, [ws])).toHaveLength(1);
    expect(await svc(`select action from audit_log where org_id = $1 order by id`, [org])).toEqual([
      { action: 'organization.create' },
      { action: 'workspace.create' },
    ]);
  });

  it('adds a second business to an org the caller owns', async () => {
    const ws2 = await createWs(A, org, null, 'Night Owl');
    expect(await svc(`select role from memberships where workspace_id = $1`, [ws2])).toEqual([{ role: 'owner' }]);
  });

  it('refuses a business in an org the caller does not own', async () => {
    await expect(createWs(B, org, null, 'Sneaky')).rejects.toThrow(/not_org_owner/);
  });

  it('is not callable by signed-in clients', async () => {
    await expect(
      asUser(db, A, (tx) => tx.query(`select create_workspace($1, null, 'x', 'y', 'UTC', null)`, [A])),
    ).rejects.toThrow(/permission denied/);
  });

  describe('members', () => {
    it('finds users by email regardless of case', async () => {
      expect(await svc(`select find_user_id_by_email('EDITOR@example.test') as id`)).toEqual([{ id: E }]);
      expect(await svc(`select find_user_id_by_email('nobody@example.test') as id`)).toEqual([{ id: null }]);
    });

    it('lets the owner add an editor and lists emails', async () => {
      await svc(`select set_member_role($1, $2, $3, 'editor')`, [A, ws, E]);
      const rows = await svc<{ email: string; role: string }>(`select email, role from list_members($1)`, [ws]);
      expect(rows).toEqual(expect.arrayContaining([{ email: 'founder@example.test', role: 'owner' }, { email: 'editor@example.test', role: 'editor' }]));
    });

    it('does not let an admin create admins or owners', async () => {
      await svc(`select set_member_role($1, $2, $3, 'admin')`, [A, ws, B]);
      await expect(svc(`select set_member_role($1, $2, $3, 'admin')`, [B, ws, E])).rejects.toThrow(/not_allowed/);
      await expect(svc(`select set_member_role($1, $2, $3, 'owner')`, [B, ws, B])).rejects.toThrow(/not_allowed/);
    });

    it('does not let an editor manage members', async () => {
      await expect(svc(`select set_member_role($1, $2, $3, 'viewer')`, [E, ws, B])).rejects.toThrow(/not_allowed/);
    });

    it('never removes or demotes the last owner', async () => {
      await expect(svc(`select set_member_role($1, $2, $3, 'viewer')`, [A, ws, A])).rejects.toThrow(/last_owner/);
      await expect(svc(`select remove_member($1, $2, $3)`, [A, ws, A])).rejects.toThrow(/last_owner/);
    });

    it('removes a member and audits it', async () => {
      await svc(`select remove_member($1, $2, $3)`, [A, ws, E]);
      expect(await svc(`select 1 from memberships where workspace_id = $1 and user_id = $2`, [ws, E])).toHaveLength(0);
      expect(await svc(`select 1 from audit_log where workspace_id = $1 and action = 'member.remove'`, [ws])).toHaveLength(1);
    });
  });

  describe('set_workspace_holds', () => {
    it('lets only the owner change rules', async () => {
      await expect(
        svc(`select set_workspace_holds($1, $2, '{linkedin}', true, false, false)`, [B, ws]),
      ).rejects.toThrow(/not_owner/);
    });

    it('saves rules with a before/after audit row', async () => {
      await svc(`select set_workspace_holds($1, $2, '{linkedin}', true, false, false)`, [A, ws]);
      const [h] = await svc<{ blocked_platforms: string; require_child_consent: boolean }>(
        `select blocked_platforms::text, require_child_consent from workspace_holds where workspace_id = $1`, [ws]);
      expect(h).toEqual({ blocked_platforms: '{linkedin}', require_child_consent: true });
      const [a] = await svc<{ before: { require_child_consent: boolean }; after: { require_child_consent: boolean } }>(
        `select before, after from audit_log where workspace_id = $1 and action = 'holds.update'`, [ws]);
      expect(a!.before.require_child_consent).toBe(false);
      expect(a!.after.require_child_consent).toBe(true);
    });
  });
});
