// Migration 0013: connecting an account for automatic posting, its stored tokens, and the runner's lock and secret.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;
let bsky: string;
let x: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const connect = (actor: string, account: string, workspace = ws, ciphertext = 'v1.sealed') =>
  svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, $4::text)`, [actor, workspace, account, ciphertext]);
const account = async (id: string) => (await svc<{ mode: string; token_ref: string | null; status: string }>(
  `select publish_mode as mode, token_ref, status::text as status from social_accounts where id = $1::uuid`, [id]))[0]!;
const secret = async (id: string) => (await svc<{ s: { ciphertext: string; version: number } | null }>(
  `select engine_account_secret($1::uuid) as s`, [id]))[0]!.s;
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${OWNER}', 'founder@example.test'), ('${ADMIN}', 'admin@example.test'), ('${EDITOR}', 'editor@example.test'), ('${STRANGER}', 'stranger@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other', 'UTC', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'editor')`, [ws, ADMIN, EDITOR]);
  bsky = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'pinehillpottery.bsky.social') as id`, [OWNER, ws]))[0]!.id;
  x = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'google_business', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('connect_account', () => {
  it('refuses editors, strangers, another business, and platforms Own Your Post cannot post to', async () => {
    await expect(connect(EDITOR, bsky)).rejects.toThrow('not_allowed');
    await expect(connect(STRANGER, bsky)).rejects.toThrow('not_allowed');
    await expect(connect(STRANGER, bsky, other)).rejects.toThrow('unknown_account');
    await expect(connect(OWNER, x)).rejects.toThrow('platform_not_supported');
    await expect(connect(OWNER, bsky, ws, '')).rejects.toThrow('no_tokens');
    expect(await account(bsky)).toMatchObject({ mode: 'assisted', token_ref: null });
    expect(await secret(bsky)).toBeNull();
  });

  it('stores the sealed tokens, switches the account to automatic, and writes the audit row without them', async () => {
    await connect(ADMIN, bsky, ws, 'v1.first');
    expect(await account(bsky)).toMatchObject({ mode: 'auto', token_ref: `account_secrets:${bsky}` });
    expect(await secret(bsky)).toEqual({ ciphertext: 'v1.first', version: 1 });
    const audit = await svc<{ after: unknown; before: unknown }>(
      `select before, after from audit_log where action = 'account.connect' and subject_id = $1::uuid`, [bsky]);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('v1.first');

    // Connecting again replaces the tokens.
    await connect(OWNER, bsky, ws, 'v1.second');
    expect(await secret(bsky)).toEqual({ ciphertext: 'v1.second', version: 2 });
  });

  it('with "everything waits for the owner" on, only the owner connects', async () => {
    await svc(`update workspace_holds set require_owner_approval_for_changes = true where workspace_id = $1::uuid`, [ws]);
    await expect(connect(ADMIN, bsky)).rejects.toThrow('owner_only');
    await expect(svc(`select account_post_by_hand($1::uuid, $2::uuid, $3::uuid)`, [ADMIN, ws, bsky])).rejects.toThrow('owner_only');
    await svc(`update workspace_holds set require_owner_approval_for_changes = false where workspace_id = $1::uuid`, [ws]);
  });

  it('members and visitors can never read the tokens or call the functions', async () => {
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select * from account_secrets`))).resolves.toMatchObject({ rows: [] });
      await expect(as((tx) => tx.query(`update account_secrets set ciphertext = 'x'`))).resolves.toMatchObject({ affectedRows: 0 });
      await expect(as((tx) => tx.query(`select engine_account_secret($1::uuid)`, [bsky]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'x')`, [OWNER, ws, bsky]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select engine_runner_secret_ok('x')`))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select * from engine_config`))).resolves.toMatchObject({ rows: [] });
    }
  });
});

describe('stored tokens', () => {
  it('a refresh is saved only by the run that read the current version', async () => {
    const before = (await secret(bsky))!;
    const save = async (expectVersion: number, ciphertext: string) => (await svc<{ ok: boolean }>(
      `select engine_save_account_secret($1::uuid, $2::text, $3::int) as ok`, [bsky, ciphertext, expectVersion]))[0]!.ok;
    expect(await save(before.version, 'v1.rotated')).toBe(true);
    expect(await save(before.version, 'v1.stale')).toBe(false);
    expect(await secret(bsky)).toEqual({ ciphertext: 'v1.rotated', version: before.version + 1 });
  });
});

describe('automatic and hand-posted accounts at post time', () => {
  it('a due post on a connected account is left for the engine; a hand-posted one goes to its owner', async () => {
    const target = async (acct: string) => {
      const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Mail day!', $3::timestamptz, 'America/New_York', $4::jsonb) as id`,
        [OWNER, ws, inMinutes(30), JSON.stringify([{ accountId: acct, postType: 'text' }])]))[0]!.id;
      await svc(`update post_targets set due_at = engine_now() - interval '1 minute' where post_id = $1::uuid`, [post]);
      return post;
    };
    const auto = await target(bsky);
    const hand = await target(x);
    await svc(`select engine_hand_due_to_owner()`);
    const status = async (post: string) => (await svc<{ s: string }>(`select status::text as s from post_targets where post_id = $1::uuid`, [post]))[0]!.s;
    expect(await status(auto)).toBe('scheduled');
    expect(await status(hand)).toBe('awaiting_owner');
    expect((await svc<{ needed: boolean }>(`select engine_sweep_needed() as needed`))[0]!.needed).toBe(true);
  });

  it('takes photos on a connected account, and refuses to connect an account with hand-posted photo posts waiting', async () => {
    const asset = (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, mime, bytes, width, height, checksum_sha256, source)
       values ($1::uuid, 'k/a.jpg', 'image/jpeg', 10, 1080, 1080, 'abc', 'upload') returning id`, [ws]))[0]!.id;
    const withPhoto = (acct: string) => svc(
      `select create_post($1::uuid, $2::uuid, 'With a photo', null, 'America/New_York', $3::jsonb, array[$4::uuid], true)`,
      [OWNER, ws, JSON.stringify([{ accountId: acct, postType: 'text' }]), asset]);
    await withPhoto(bsky);

    const second = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'second.bsky.social') as id`, [OWNER, ws]))[0]!.id;
    await withPhoto(second);
    await expect(connect(OWNER, second)).rejects.toThrow('has_photo_posts');
    expect((await account(second)).mode).toBe('assisted');
  });
});

describe('account_post_by_hand and remove', () => {
  it('switches back, deletes the tokens, and scheduled posts become reminders', async () => {
    await svc(`select account_post_by_hand($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, bsky]);
    expect(await account(bsky)).toMatchObject({ mode: 'assisted', token_ref: null, status: 'active' });
    expect(await secret(bsky)).toBeNull();
    await svc(`select engine_hand_due_to_owner()`);
    expect((await svc<{ n: number }>(
      `select count(*)::int as n from post_targets where account_id = $1::uuid and status = 'awaiting_owner'`, [bsky]))[0]!.n).toBe(1);
  });

  it('removing a connected account forgets its tokens', async () => {
    const acct = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'gone.bsky.social') as id`, [OWNER, ws]))[0]!.id;
    await connect(OWNER, acct);
    expect(await secret(acct)).not.toBeNull();
    await svc(`select remove_account($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, acct]);
    expect(await secret(acct)).toBeNull();
  });
});

describe('the runner', () => {
  it('lets one run hold the lock, frees it on unlock, and gives up a lock whose time ran out', async () => {
    const lock = async (holder: string, ttl = 290) => (await svc<{ ok: boolean }>(`select engine_runner_lock($1::text, $2::int) as ok`, [holder, ttl]))[0]!.ok;
    expect(await lock('run-a')).toBe(true);
    expect(await lock('run-b')).toBe(false);
    expect(await lock('run-a')).toBe(true);      // the holder may extend its own lock
    await svc(`select engine_runner_unlock('run-b')`);
    expect(await lock('run-b')).toBe(false);     // only the holder unlocks
    await svc(`select engine_runner_unlock('run-a')`);
    expect(await lock('run-b')).toBe(true);
    await svc(`select engine_runner_unlock('run-b')`);
    expect(await lock('run-dead', -1)).toBe(true);
    expect(await lock('run-c')).toBe(true);      // the dead run's lock had expired
    await svc(`select engine_runner_unlock('run-c')`);
  });

  it('while a run is under way, an automatic account cannot be switched to hand-posting or removed', async () => {
    const acct = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'midrun.bsky.social') as id`, [OWNER, ws]))[0]!.id;
    await connect(OWNER, acct);
    expect((await svc<{ ok: boolean }>(`select engine_runner_lock('run-live', 310) as ok`))[0]!.ok).toBe(true);
    expect((await svc<{ live: boolean }>(`select engine_runner_live() as live`))[0]!.live).toBe(true);
    await expect(svc(`select account_post_by_hand($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, acct])).rejects.toThrow('runner_busy');
    await expect(svc(`select remove_account($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, acct])).rejects.toThrow('runner_busy');
    // The app's remove also cancels waiting posts; refused, it must leave them exactly as they were.
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Still going out', $3::timestamptz, 'America/New_York', $4::jsonb) as id`,
      [OWNER, ws, inMinutes(90), JSON.stringify([{ accountId: acct, postType: 'text' }])]))[0]!.id;
    const postStatus = async () => (await svc<{ s: string }>(`select status::text as s from post_targets where post_id = $1::uuid`, [post]))[0]!.s;
    await expect(svc(`select remove_account_cancelling($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, acct])).rejects.toThrow('runner_busy');
    await expect(svc(`select remove_account_cancelling($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, ws, acct])).rejects.toThrow('not_allowed');
    expect(await postStatus()).toBe('scheduled');
    expect(await account(acct)).toMatchObject({ mode: 'auto' });
    expect(await secret(acct)).not.toBeNull();
    // A hand-posted account has nothing a run could use, so it can still be removed.
    const hand = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'threads', 'midrun') as id`, [OWNER, ws]))[0]!.id;
    await svc(`select remove_account($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, hand]);

    await svc(`select engine_runner_unlock('run-live')`);
    expect((await svc<{ live: boolean }>(`select engine_runner_live() as live`))[0]!.live).toBe(false);
    // With no run under way the same call cancels the waiting post and removes the account together.
    const cancelled = (await svc<{ n: number }>(`select remove_account_cancelling($1::uuid, $2::uuid, $3::uuid) as n`, [OWNER, ws, acct]))[0]!.n;
    expect(cancelled).toBe(1);
    expect(await postStatus()).toBe('cancelled');
    expect(await secret(acct)).toBeNull();
    expect((await svc<{ gone: boolean }>(`select removed_at is not null as gone from social_accounts where id = $1::uuid`, [acct]))[0]!.gone).toBe(true);
  });

  it('accepts only the secret the database made', async () => {
    const real = (await svc<{ value: string }>(`select value from engine_config where key = 'runner_secret'`))[0]!.value;
    expect(real).toMatch(/^[0-9a-f]{64}$/);
    const ok = async (s: string) => (await svc<{ ok: boolean }>(`select engine_runner_secret_ok($1::text) as ok`, [s]))[0]!.ok;
    expect(await ok(real)).toBe(true);
    expect(await ok('')).toBe(false);
    expect(await ok(real.slice(0, 40))).toBe(false);
  });
});
