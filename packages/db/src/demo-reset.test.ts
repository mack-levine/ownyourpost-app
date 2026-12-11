// Migration 0048: the nightly demo reset touches only the business named in engine_config.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let demo: string;
let other: string;

const svc = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = unknown>(sql: string, params: unknown[] = []) => (await svc<{ v: T }>(sql, params))[0]!.v;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const post = async (ws: string, caption: string) => {
  const acct = await one<string>(`select id as v from social_accounts where workspace_id = $1::uuid limit 1`, [ws]);
  return one<string>(`select create_post($1::uuid, $2::uuid, $3, $4::timestamptz, 'America/New_York', $5::jsonb) as v`,
    [OWNER, ws, caption, inHours(5), JSON.stringify([{ accountId: acct }])]);
};
const live = (ws: string) => one<number>(`select count(*)::int as v from posts where workspace_id = $1::uuid and deleted_at is null`, [ws]);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  demo = await one<string>(`select create_workspace($1, null, 'Demo Org', 'Demo Shop', 'America/New_York', null) as v`, [OWNER]);
  other = await one<string>(`select create_workspace($1, null, 'Real Org', 'Real Shop', 'America/New_York', null) as v`, [OWNER]);
  await svc(`select add_assisted_account($1, $2, 'x', 'demoshop')`, [OWNER, demo]);
  await svc(`select add_assisted_account($1, $2, 'x', 'realshop')`, [OWNER, other]);
});
afterAll(async () => db.close());

describe('demo reset', () => {
  it('does nothing until a demo business is named', async () => {
    await post(demo, 'Waits');
    expect(await one<number>(`select demo_reset() as v`)).toBe(0);
    expect(await live(demo)).toBe(1);
  });

  it('clears the demo calendar, re-blocks self-posting platforms, and leaves other businesses alone', async () => {
    await post(demo, 'Second');
    await post(other, 'Real post');
    const before = await live(demo);
    const otherBefore = await live(other);
    await svc(`update workspace_holds set blocked_platforms = '{bluesky}' where workspace_id = $1::uuid`, [demo]);
    await svc(`update workspace_holds set blocked_platforms = '{tiktok}' where workspace_id = $1::uuid`, [other]);
    await svc(`insert into engine_config (key, value) values ('demo_workspace_id', $1)
      on conflict (key) do update set value = excluded.value`, [demo]);

    expect(await one<number>(`select demo_reset() as v`)).toBe(before);
    expect(before).toBeGreaterThan(0);
    expect(await live(demo)).toBe(0);
    expect(await live(other)).toBe(otherBefore);
    expect(await one<string[]>(`select blocked_platforms::text[] as v from workspace_holds where workspace_id = $1::uuid`, [other]))
      .toEqual(['tiktok']);
    expect(await svc(`select distinct t.status::text as status from post_targets t join posts p on p.id = t.post_id where p.workspace_id = $1::uuid`, [demo]))
      .toEqual([{ status: 'cancelled' }]);
    const blocked = await one<string[]>(`select blocked_platforms::text[] as v from workspace_holds where workspace_id = $1::uuid`, [demo]);
    expect([...blocked].sort()).toEqual(['bluesky', 'discord', 'facebook_page', 'instagram', 'mastodon', 'slack', 'telegram', 'threads', 'tiktok']);
    expect(await one<number>(`select demo_reset() as v`)).toBe(0);
  });

  it('does nothing when the setting is not an id', async () => {
    await svc(`insert into engine_config (key, value) values ('demo_workspace_id', 'not-an-id')
      on conflict (key) do update set value = excluded.value`);
    expect(await one<number>(`select demo_reset() as v`)).toBe(0);
  });
});
