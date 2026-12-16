// Migration 0065: Substack and Reddit are linked and posted by hand; neither can become automatic.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
});
afterAll(async () => db.close());

describe('Substack and Reddit', () => {
  for (const [platform, handle, label] of [['substack', 'pinehill', 'Substack'], ['reddit', 'pine_hill_pottery', 'Reddit']] as const) {
    it(`${label}: links as a hand-posted account with its own name, and cannot be made automatic`, async () => {
      const id = (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3::platform, $4) as id`, [OWNER, ws, platform, `@${handle}`]))[0]!.id;
      const [row] = await svc<{ m: string; h: string; l: string }>(
        `select publish_mode as m, handle as h, platform_label(platform) as l from social_accounts where id = $1::uuid`, [id]);
      expect(row).toEqual({ m: 'assisted', h: handle, l: label });
      await expect(svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed', null)`, [OWNER, ws, id])).rejects.toThrow('platform_not_supported');
      const post = (await svc<{ id: string }>(
        `select create_post($1::uuid, $2::uuid, 'Kiln day', null, 'America/New_York', $3::jsonb, '{}'::uuid[], true) as id`,
        [OWNER, ws, JSON.stringify([{ accountId: id, postType: 'text' }])]))[0]!.id;
      expect(post).toMatch(/^[0-9a-f-]{36}$/);
    });
  }
});
