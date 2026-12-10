// Migration 0047: one alert per post waiting for approval, closed once nothing on it is waiting.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
let db: TestDb;
let ws: string;
let x: string;
let bsky: string;

const svc = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = unknown>(sql: string, params: unknown[] = []) => (await svc<{ v: T }>(sql, params))[0]!.v;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const openAlerts = (post: string) =>
  svc<{ code: string; severity: string }>(`select code, severity from alerts where dedupe_key = $1 and resolved_at is null`, [`approval:${post}`]);
const editorPost = (caption: string) => one<string>(
  `select create_post($1::uuid, $2::uuid, $3, $4::timestamptz, 'America/New_York', $5::jsonb) as v`,
  [EDITOR, ws, caption, inHours(5), JSON.stringify([{ accountId: x }, { accountId: bsky }])]);
const decide = async (post: string, approve: boolean) => {
  const version = await one<number>(`select content_version as v from posts where id = $1::uuid`, [post]);
  await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, $4, $5, null)`, [OWNER, ws, post, version, approve]);
};

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test')`);
  ws = await one<string>(`select create_workspace($1, null, 'Founder Co', 'Test Shop', 'America/New_York', null) as v`, [OWNER]);
  await svc(`insert into memberships (user_id, workspace_id, role) values ($1, $2, 'editor')`, [EDITOR, ws]);
  x = await one<string>(`select add_assisted_account($1, $2, 'x', 'testshop') as v`, [OWNER, ws]);
  bsky = await one<string>(`select add_assisted_account($1, $2, 'bluesky', 'testshop.bsky.social') as v`, [OWNER, ws]);
});
afterAll(async () => db.close());

describe('approval alerts', () => {
  it('opens one alert for a post sent for approval on two accounts, and closes it when approved', async () => {
    const post = await editorPost('Needs a yes');
    expect(await svc(`select status::text from post_targets where post_id = $1::uuid`, [post])).toEqual([
      { status: 'pending_approval' }, { status: 'pending_approval' }]);
    expect(await openAlerts(post)).toEqual([{ code: 'approval.needed', severity: 'amber' }]);
    // Tied to the post, not one account, so cancelling one account's target can't close it for the others.
    expect(await svc(`select target_id from alerts where dedupe_key = $1`, [`approval:${post}`])).toEqual([{ target_id: null }]);
    await decide(post, true);
    expect(await openAlerts(post)).toEqual([]);
  });

  it('closes it when the post is sent back for changes', async () => {
    const post = await editorPost('Try again');
    expect(await openAlerts(post)).toHaveLength(1);
    await decide(post, false);
    expect(await openAlerts(post)).toEqual([]);
  });
});
