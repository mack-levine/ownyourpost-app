// Migration 0042: the public API's keys and functions, and outgoing webhooks.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const OTHER = randomUUID();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
let db: TestDb;
let zip: string;
let other: string;
let x: string;
let bsky: string;
let tiktok: string;
let otherX: string;
let writeKey: string;
let readKey: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const one = async <T = unknown>(sql: string, params: unknown[] = []) => (await svc<{ v: T }>(sql, params))[0]!.v;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

const makeKey = (actor: string, ws: string, scope: string, secret: string) =>
  one<string>(`select api_key_create($1::uuid, $2::uuid, 'Zapier', $3, $4, 'sst_abcd') as v`, [actor, ws, scope, sha(secret)]);
const use = (secret: string, write = false) =>
  one<Record<string, unknown> | null>(`select api_key_use($1, $2) as v`, [sha(secret), write]);
const createPost = (key: string, caption: string, at: string | null, targets: unknown[], media: string[] = []) =>
  one<string>(`select api_create_post($1::uuid, $2, $3::timestamptz, $4::jsonb, $5::uuid[]) as v`, [key, caption, at, JSON.stringify(targets), media]);
const statuses = (post: string) =>
  svc<{ status: string }>(`select status::text from post_targets where post_id = $1::uuid order by account_id`, [post]).then((r) => r.map((x) => x.status));
const deliveries = (event?: string) =>
  svc<{ id: string; event: string; payload: { type: string; businessId: string; data: Record<string, unknown> }; status: string; attempts: number }>(
    `select id, event, payload, status, attempts from webhook_deliveries ${event ? 'where event = $1' : ''} order by created_at, id`, event ? [event] : []);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${ADMIN}', 'admin@example.test'),
    ('${EDITOR}', 'editor@example.test'), ('${OTHER}', 'other@example.test')`);
  zip = await one<string>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as v`, [OWNER]);
  other = await one<string>(`select create_workspace($1, null, 'Other Co', 'Other Business', 'America/New_York', null) as v`, [OTHER]);
  await svc(`insert into memberships (user_id, workspace_id, role) values ($1, $3, 'admin'), ($2, $3, 'editor')`, [ADMIN, EDITOR, zip]);
  x = await one<string>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as v`, [OWNER, zip]);
  bsky = await one<string>(`select add_assisted_account($1, $2, 'bluesky', 'zip.bsky.social') as v`, [OWNER, zip]);
  tiktok = await one<string>(`insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode)
    values ($1, 'tiktok', 'tt-1', 'pinehillpottery', 'business', 'vault:test', 'auto') returning id as v`, [zip]);
  otherX = await one<string>(`select add_assisted_account($1, $2, 'x', 'otherbiz') as v`, [OTHER, other]);
  writeKey = await makeKey(OWNER, zip, 'read_write', 'write-secret');
  readKey = await makeKey(ADMIN, zip, 'read', 'read-secret');
  await svc(`insert into engine_config (key, value) values ('app_url', 'https://app.example.test')`);
});
afterAll(async () => db.close());

describe('API keys', () => {
  it('only an owner or admin makes or revokes keys, and only the hash is kept', async () => {
    await expect(makeKey(EDITOR, zip, 'read', 'editor-secret')).rejects.toThrow('not_allowed');
    await expect(makeKey(OTHER, zip, 'read', 'outsider-secret')).rejects.toThrow('not_allowed');
    await expect(makeKey(OWNER, zip, 'admin', 'bad-scope')).rejects.toThrow('bad_scope');
    const stored = await svc<{ key_sha256: string }>(`select key_sha256 from api_keys where id = $1::uuid`, [writeKey]);
    expect(stored[0]!.key_sha256).toBe(sha('write-secret'));
    const audit = await svc(`select 1 from audit_log where action = 'api_key.create' and subject_id = $1::uuid`, [writeKey]);
    expect(audit).toHaveLength(1);
  });

  it('a live key says which business it is for; an unknown or malformed one gets nothing', async () => {
    expect(await use('write-secret')).toEqual({ keyId: writeKey, workspaceId: zip, scope: 'read_write' });
    expect(await use('nope')).toBeNull();
    expect(await one(`select api_key_use('short', false) as v`)).toBeNull();
  });

  it('a read key cannot write, at the door and in every write function', async () => {
    expect(await use('read-secret', true)).toEqual({ error: 'read_only' });
    await expect(createPost(readKey, 'Hi', null, [{ accountId: x }])).rejects.toThrow('read_only');
  });

  it('counts calls per minute: 120 in all, 30 writes', async () => {
    const k = await makeKey(OWNER, zip, 'read_write', 'busy-secret');
    await svc(`insert into api_key_usage (key_id, minute, requests, writes) values ($1::uuid, date_trunc('minute', engine_now()), 119, 29)`, [k]);
    expect(await use('busy-secret', true)).toMatchObject({ keyId: k });
    const limited = await use('busy-secret', true);
    expect(limited).toMatchObject({ error: 'rate_limited' });
    expect((limited as { retryAfter: number }).retryAfter).toBeGreaterThanOrEqual(1);
    // Over the write limit, reads still work until the 120 calls are used.
    await svc(`update api_key_usage set requests = 50, writes = 31 where key_id = $1::uuid`, [k]);
    expect(await use('busy-secret')).toMatchObject({ keyId: k });
    expect(await use('busy-secret', true)).toMatchObject({ error: 'rate_limited' });
    await svc(`update api_key_usage set requests = 120 where key_id = $1::uuid`, [k]);
    expect(await use('busy-secret')).toMatchObject({ error: 'rate_limited' });
  });

  it('stops working when revoked, or when its maker is no longer an owner or admin', async () => {
    const k = await makeKey(ADMIN, zip, 'read', 'demoted-secret');
    expect(await use('demoted-secret')).toMatchObject({ keyId: k });
    await svc(`update memberships set role = 'editor' where user_id = $1::uuid and workspace_id = $2::uuid`, [ADMIN, zip]);
    expect(await use('demoted-secret')).toBeNull();
    await expect(one(`select api_list_accounts($1::uuid) as v`, [k])).rejects.toThrow('unknown_key');
    await svc(`update memberships set role = 'admin' where user_id = $1::uuid and workspace_id = $2::uuid`, [ADMIN, zip]);

    await expect(svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, zip, k])).rejects.toThrow('not_allowed');
    // Another business's owner: the key is not theirs to find.
    await expect(svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [OTHER, other, k])).rejects.toThrow('unknown_key');
    await svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, k]);
    expect(await use('demoted-secret')).toBeNull();
    await expect(one(`select api_list_accounts($1::uuid) as v`, [k])).rejects.toThrow('unknown_key');
  });
});

describe('API reads', () => {
  it('lists the business’s own accounts and nothing secret', async () => {
    const accounts = await one<{ id: string; platform: string; postedBy: string }[]>(`select api_list_accounts($1::uuid) as v`, [readKey]);
    expect(accounts.map((a) => a.id).sort()).toEqual([x, bsky, tiktok].sort());
    expect(JSON.stringify(accounts)).not.toMatch(/vault|token/);
    expect(accounts.find((a) => a.id === tiktok)).toMatchObject({ platform: 'tiktok', postedBy: 'sentstamp', needsReconnect: false });
    const [{ name }] = (await svc<{ name: string }>(`select name from workspaces where id = $1::uuid`, [zip])) as [{ name: string }];
    expect(accounts.every((a) => (a as { business?: string }).business === name)).toBe(true);
  });

  it('gets a post with each account’s status and live link, but never another business’s post', async () => {
    const post = await createPost(writeKey, 'Mail day', null, [{ accountId: x }]);
    const got = await one<{ id: string; accounts: { accountId: string; status: string; link: string | null }[] }>(`select api_get_post($1::uuid, $2::uuid) as v`, [readKey, post]);
    expect(got).toMatchObject({ id: post, status: 'draft', caption: 'Mail day', accounts: [{ accountId: x, status: 'draft', link: null }] });
    const theirs = await one<string>(`select create_post($1::uuid, $2::uuid, 'Theirs', null, 'America/New_York', $3::jsonb) as v`,
      [OTHER, other, JSON.stringify([{ accountId: otherX }])]);
    await expect(one(`select api_get_post($1::uuid, $2::uuid) as v`, [readKey, theirs])).rejects.toThrow('unknown_post');
  });

  it('lists posts in a window of at most 93 days', async () => {
    const timed = await createPost(writeKey, 'Next week', inHours(24 * 7), [{ accountId: x }]);
    const far = await createPost(writeKey, 'Next quarter', inHours(24 * 100), [{ accountId: x }]);
    const list = await one<{ truncated: boolean; posts: { id: string }[] }>(`select api_list_posts($1::uuid, $2::timestamptz, $3::timestamptz) as v`,
      [readKey, inHours(-1), inHours(24 * 30)]);
    const ids = list.posts.map((p) => p.id);
    expect(ids).toContain(timed);
    expect(ids).not.toContain(far);
    expect(list.truncated).toBe(false);
    await expect(svc(`select api_list_posts($1::uuid, $2::timestamptz, $3::timestamptz)`, [readKey, inHours(0), inHours(24 * 94)])).rejects.toThrow('bad_range');
    await expect(svc(`select api_list_posts($1::uuid, $2::timestamptz, $3::timestamptz)`, [readKey, inHours(2), inHours(1)])).rejects.toThrow('bad_range');
  });
});

describe('API writes', () => {
  it('a post with a time always waits for approval, even from an owner’s key', async () => {
    const post = await createPost(writeKey, 'Box day', inHours(30), [{ accountId: x }, { accountId: bsky, caption: 'Box day on Bluesky' }]);
    expect(await statuses(post)).toEqual(['pending_approval', 'pending_approval']);
    const audit = await svc<{ actor_kind: string; actor_id: string }>(`select actor_kind::text, actor_id from audit_log where action = 'api.post.create' and subject_id = $1::uuid`, [post]);
    expect(audit).toEqual([{ actor_kind: 'api_key', actor_id: writeKey }]);
  });

  it('a post with no time is a draft', async () => {
    expect(await statuses(await createPost(writeKey, 'Someday', null, [{ accountId: x }]))).toEqual(['draft']);
  });

  it('refuses another business’s account, TikTok posted by Own Your Post, and a blocked platform', async () => {
    await expect(createPost(writeKey, 'Hi', null, [{ accountId: otherX }])).rejects.toThrow('unknown_account');
    await expect(createPost(writeKey, 'Hi', null, [{ accountId: 'not-a-uuid' }])).rejects.toThrow('unknown_account');
    await expect(createPost(writeKey, 'Hi', null, [{ accountId: tiktok }])).rejects.toThrow('tiktok_needs_person');
    await expect(createPost(writeKey, '  ', null, [{ accountId: x }])).rejects.toThrow('empty_caption');
    await expect(createPost(writeKey, 'Hi', null, [{ accountId: x, postType: 'story' }])).rejects.toThrow('bad_post_type');
    await svc(`update workspace_holds set blocked_platforms = '{x}' where workspace_id = $1::uuid`, [zip]);
    await expect(createPost(writeKey, 'Hi', null, [{ accountId: x }])).rejects.toThrow('platform_blocked');
    await svc(`update workspace_holds set blocked_platforms = '{}' where workspace_id = $1::uuid`, [zip]);
  });

  it('adds a photo only under the business’s own folder, and never records child consent', async () => {
    const asset = randomUUID();
    const add = (key: string, id = asset) => svc(`select api_add_media($1::uuid, $2::uuid, $3, 'image/jpeg', 1000, 800, 1000, $4, 'A box of letters')`,
      [writeKey, id, key, 'a'.repeat(64)]);
    await expect(add(`ws/${other}/originals/${asset}/api.jpg`)).rejects.toThrow('bad_storage_key');
    await expect(add(`ws/${zip}/originals/${randomUUID()}/api.jpg`)).rejects.toThrow('bad_storage_key');
    await expect(svc(`select api_add_media($1::uuid, $2::uuid, $3, 'image/gif', 10, 1, 1, $4, null)`,
      [writeKey, asset, `ws/${zip}/originals/${asset}/a.gif`, 'a'.repeat(64)])).rejects.toThrow('photo_type');
    await add(`ws/${zip}/originals/${asset}/api.jpg`);

    await svc(`update workspace_holds set require_child_consent = true where workspace_id = $1::uuid`, [zip]);
    await expect(createPost(writeKey, 'With a photo', null, [{ accountId: x, postType: 'feed_image' }], [asset])).rejects.toThrow('child_consent_needed');
    const consent = await svc<{ at: string | null }>(`select child_consent_at as at from media_assets where id = $1::uuid`, [asset]);
    expect(consent[0]!.at).toBeNull();
    await svc(`update workspace_holds set require_child_consent = false where workspace_id = $1::uuid`, [zip]);
    const post = await createPost(writeKey, 'With a photo', null, [{ accountId: x, postType: 'feed_image' }], [asset]);
    expect(await svc(`select asset_id from post_media where post_id = $1::uuid`, [post])).toEqual([{ asset_id: asset }]);
  });

  it('cancels what is waiting, keeps the post on record, and refuses while it is going out', async () => {
    const post = await createPost(writeKey, 'Cancel me', inHours(40), [{ accountId: x }, { accountId: bsky }]);
    expect(await one(`select api_cancel_post($1::uuid, $2::uuid) as v`, [writeKey, post])).toBe(2);
    expect(await statuses(post)).toEqual(['cancelled', 'cancelled']);
    expect(await svc(`select deleted_at from posts where id = $1::uuid`, [post])).toEqual([{ deleted_at: null }]);
    await expect(svc(`select api_cancel_post($1::uuid, $2::uuid)`, [writeKey, post])).rejects.toThrow('nothing_waiting');
    await expect(svc(`select api_cancel_post($1::uuid, $2::uuid)`, [readKey, post])).rejects.toThrow('read_only');

    // Where everything waits for the owner, a key may cancel what nobody approved yet, not what a person scheduled.
    await svc(`update workspace_holds set require_owner_approval_for_changes = true where workspace_id = $1::uuid`, [zip]);
    const held = await createPost(writeKey, 'Still a proposal', inHours(41), [{ accountId: x }]);
    expect(await one(`select api_cancel_post($1::uuid, $2::uuid) as v`, [writeKey, held])).toBe(1);
    const approved = await one<string>(`select create_post($1::uuid, $2::uuid, 'Owner scheduled', $3::timestamptz, 'America/New_York', $4::jsonb) as v`,
      [OWNER, zip, inHours(42), JSON.stringify([{ accountId: x }])]);
    expect(await statuses(approved)).toEqual(['scheduled']);
    await expect(svc(`select api_cancel_post($1::uuid, $2::uuid)`, [writeKey, approved])).rejects.toThrow('owner_must_approve');
    expect(await statuses(approved)).toEqual(['scheduled']);
    await svc(`update workspace_holds set require_owner_approval_for_changes = false where workspace_id = $1::uuid`, [zip]);

    const going = await one<string>(`select create_post($1::uuid, $2::uuid, 'Going', $3::timestamptz, 'America/New_York', $4::jsonb) as v`,
      [OWNER, zip, inHours(1), JSON.stringify([{ accountId: x }])]);
    const t = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid`, [going]))[0]!.id;
    await svc(`select engine_update_target($1::uuid, '{"status":"scheduled"}', 'publishing', '{}', 'test', 'system', null)`, [t]);
    await expect(svc(`select api_cancel_post($1::uuid, $2::uuid)`, [writeKey, going])).rejects.toThrow('post_in_flight');
  });

  it('has no function to approve, delete, or disconnect: members and visitors can call none of them', async () => {
    const fns = await svc<{ name: string }>(`select proname as name from pg_proc where proname like 'api\\_%'`);
    expect(fns.map((f) => f.name).filter((n) => /approve|delete|disconnect|remove|billing/.test(n))).toEqual([]);
    for (const as of [(fn: Parameters<typeof asAnon>[1]) => asAnon(db, fn), (fn: Parameters<typeof asAnon>[1]) => asUser(db, OWNER, fn)]) {
      await expect(as((tx) => tx.query(`select api_key_use($1, false)`, [sha('write-secret')]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select api_list_accounts($1::uuid)`, [writeKey]))).rejects.toThrow(/permission denied/);
      await expect(as((tx) => tx.query(`select webhook_claim(10)`))).rejects.toThrow(/permission denied/);
      for (const t of ['api_keys', 'api_key_usage', 'webhook_endpoints', 'webhook_deliveries']) {
        await expect(as((tx) => tx.query(`select * from ${t}`))).rejects.toThrow(/permission denied/);
      }
    }
  });
});

describe('webhooks', () => {
  let hook: string;
  let quiet: string;

  beforeAll(async () => {
    hook = randomUUID();
    quiet = randomUUID();
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/sentstamp',
      array['post.published', 'post.failed', 'post.needs_approval', 'account.needs_reconnect'], 'v1.sealed-test')`, [OWNER, zip, hook]);
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://quiet.example.test/', array['post.failed'], 'v1.sealed-quiet')`,
      [ADMIN, zip, quiet]);
    await svc(`delete from webhook_deliveries`);
  });

  it('only an owner or admin adds an endpoint, https only, known events only', async () => {
    const add = (actor: string, url: string, events: string[]) =>
      svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, $4, $5::text[], 'v1.sealed-x')`, [actor, zip, randomUUID(), url, events]);
    await expect(add(EDITOR, 'https://a.example.test/', ['post.failed'])).rejects.toThrow('not_allowed');
    await expect(add(OWNER, 'http://a.example.test/', ['post.failed'])).rejects.toThrow('bad_url');
    await expect(add(OWNER, 'https://user:pw@a.example.test/', ['post.failed'])).rejects.toThrow('bad_url');
    await expect(add(OWNER, 'https://a.example.test/', ['post.deleted'])).rejects.toThrow('bad_events');
    await expect(add(OWNER, 'https://a.example.test/', [])).rejects.toThrow('bad_events');
  });

  it('keeps only the host in the permanent audit log, never the path or query', async () => {
    const id = randomUUID();
    await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/in?token=receiver-secret', array['post.failed'], 'v1.sealed-x')`, [OWNER, zip, id]);
    const audit = await svc<{ after: Record<string, unknown> }>(`select after from audit_log where action = 'webhook.create' and subject_id = $1::uuid`, [id]);
    expect(audit[0]!.after).toEqual({ host: 'hooks.example.test', events: ['post.failed'] });
    await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, id]);
  });

  it('queues post.needs_approval once per post, to endpoints that want it', async () => {
    const post = await createPost(writeKey, 'Two accounts', inHours(50), [{ accountId: x }, { accountId: bsky }]);
    const queued = await deliveries('post.needs_approval');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toMatchObject({ type: 'post.needs_approval', businessId: zip,
      data: { postId: post, caption: 'Two accounts', appLink: `https://app.example.test/w/${zip}/posts/${post}` } });
    expect(await svc(`select endpoint_id from webhook_deliveries where event = 'post.needs_approval'`)).toEqual([{ endpoint_id: hook }]);
  });

  it('queues post.published per account with its live link, and post.failed with the problem', async () => {
    await svc(`delete from webhook_deliveries`);
    const post = await one<string>(`select create_post($1::uuid, $2::uuid, 'Goes out', $3::timestamptz, 'America/New_York', $4::jsonb) as v`,
      [OWNER, zip, inHours(2), JSON.stringify([{ accountId: x }, { accountId: bsky }])]);
    const [tx, tb] = (await svc<{ id: string }>(`select id from post_targets where post_id = $1::uuid order by account_id = $2::uuid desc`, [post, x])).map((r) => r.id);
    await svc(`select move_target($1::uuid, 'awaiting_owner', '{}', 'test', $2::uuid)`, [tx, OWNER]);
    await svc(`select move_target($1::uuid, 'published', jsonb_build_object('permalink', 'https://x.com/pinehillpottery/status/1', 'publishedAt', engine_now_ms()), 'test', $2::uuid)`, [tx, OWNER]);
    await svc(`select engine_update_target($1::uuid, '{"status":"scheduled"}', 'publishing', '{}', 'test', 'system', null)`, [tb]);
    await svc(`select engine_update_target($1::uuid, '{"status":"publishing"}', 'failed',
      '{"lastError":{"class":"permanent","code":"fake.rejected","message":"Bluesky refused the post.","action":"Shorten it."}}', 'test', 'system', null)`, [tb]);

    const published = await deliveries('post.published');
    expect(published).toHaveLength(1);
    expect(published[0]!.payload.data).toMatchObject({ postId: post, status: 'published', link: 'https://x.com/pinehillpottery/status/1',
      account: { id: x, platform: 'x', handle: 'pinehillpottery' } });
    const failed = await deliveries('post.failed');
    expect(failed).toHaveLength(2); // both endpoints want post.failed
    expect(failed[0]!.payload.data).toMatchObject({ postId: post, status: 'failed', problem: 'Bluesky refused the post.' });
    expect(new Set(failed.map((f) => f.payload.data.postId))).toEqual(new Set([post]));
  });

  it('queues account.needs_reconnect when an account loses its sign-in', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update social_accounts set status = 'needs_reauth' where id = $1::uuid`, [tiktok]);
    await svc(`update social_accounts set status = 'needs_reauth' where id = $1::uuid`, [tiktok]);
    const queued = await deliveries('account.needs_reconnect');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload.data).toMatchObject({ account: { id: tiktok, platform: 'tiktok' }, status: 'needs_reauth' });
    await svc(`update social_accounts set status = 'active' where id = $1::uuid`, [tiktok]);
  });

  it('a webhook problem never stops the post that fired it', async () => {
    await db.exec(`alter table webhook_deliveries add constraint broken check (event = 'never') not valid`);
    try {
      const post = await createPost(writeKey, 'Still saved', inHours(60), [{ accountId: x }]);
      expect(await statuses(post)).toEqual(['pending_approval']);
    } finally {
      await db.exec(`alter table webhook_deliveries drop constraint broken`);
    }
  });

  it('claims due deliveries once, retries with backoff, gives up after eight attempts', async () => {
    await svc(`delete from webhook_deliveries`);
    await createPost(writeKey, 'Retry me', inHours(70), [{ accountId: x }]);
    const claimed = await one<{ id: string; claim: string; url: string; secret: string; attempt: number; payload: { type: string } }[]>(`select webhook_claim(10) as v`);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ url: 'https://hooks.example.test/sentstamp', secret: 'v1.sealed-test', attempt: 1, payload: { type: 'post.needs_approval' } });
    expect(await one(`select webhook_claim(10) as v`)).toEqual([]); // locked while being sent

    const id = claimed[0]!.id;
    // Only the holder of the current claim can record the attempt.
    expect(await one(`select webhook_record($1::uuid, $2::uuid, true, 204, null) as v`, [id, randomUUID()])).toBe(false);
    expect(await one(`select webhook_record($1::uuid, $2::uuid, false, 500, 'Server error') as v`, [id, claimed[0]!.claim])).toBe(true);
    expect(await one(`select webhook_record($1::uuid, $2::uuid, true, 204, null) as v`, [id, claimed[0]!.claim])).toBe(false);
    const after = await svc<{ status: string; wait: number; locked_until: string | null }>(
      `select status, extract(epoch from next_attempt_at - now())::int as wait, locked_until from webhook_deliveries where id = $1::uuid`, [id]);
    expect(after[0]).toMatchObject({ status: 'pending', locked_until: null });
    expect(after[0]!.wait).toBeGreaterThanOrEqual(55);
    expect(after[0]!.wait).toBeLessThanOrEqual(60);

    await svc(`update webhook_deliveries set attempts = 7, next_attempt_at = now() where id = $1::uuid`, [id]);
    const eighth = await one<{ claim: string; attempt: number }[]>(`select webhook_claim(10) as v`);
    expect(eighth[0]!.attempt).toBe(8);
    await svc(`select webhook_record($1::uuid, $2::uuid, false, null, 'Timed out')`, [id, eighth[0]!.claim]);
    expect((await deliveries())[0]).toMatchObject({ status: 'gave_up' });
    expect(await one(`select webhook_claim(10) as v`)).toEqual([]);

    await expect(svc(`select webhook_redeliver($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, zip, id])).rejects.toThrow('not_allowed');
    await svc(`select webhook_redeliver($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, id]);
    const again = await one<{ id: string; claim: string }[]>(`select webhook_claim(10) as v`);
    expect(again.map((d) => d.id)).toEqual([id]);
    await svc(`select webhook_record($1::uuid, $2::uuid, true, 204, null)`, [id, again[0]!.claim]);
    expect((await deliveries())[0]).toMatchObject({ status: 'delivered' });
    expect(await svc(`select failures, failing_since from webhook_endpoints where id = $1::uuid`, [hook])).toEqual([{ failures: 0, failing_since: null }]);
  });

  it('turns an endpoint off after 15 failures in a row over more than a day, with an alert, until it is turned back on', async () => {
    await svc(`delete from webhook_deliveries`);
    await createPost(writeKey, 'Keeps failing', inHours(80), [{ accountId: x }]);
    await svc(`update webhook_endpoints set failures = 14, failing_since = now() - interval '2 days' where id = $1::uuid`, [hook]);
    const [d] = await one<{ id: string; claim: string }[]>(`select webhook_claim(10) as v`);
    await svc(`select webhook_record($1::uuid, $2::uuid, false, 404, 'Not found')`, [d!.id, d!.claim]);
    const ep = await svc<{ disabled_at: string | null }>(`select disabled_at from webhook_endpoints where id = $1::uuid`, [hook]);
    expect(ep[0]!.disabled_at).not.toBeNull();
    const alert = await svc<{ code: string; message: string }>(`select code, message from alerts where dedupe_key = $1 and resolved_at is null`, [`webhook:${hook}`]);
    expect(alert).toHaveLength(1);
    expect(alert[0]!.message).toContain('hooks.example.test');
    expect(alert[0]!.message).toMatch(/^Own Your Post stopped sending events/);   // product name, 0044

    // Turned off: nothing new is queued for it, and what is waiting is held.
    await svc(`update webhook_deliveries set next_attempt_at = now()`);
    expect(await one(`select webhook_claim(10) as v`)).toEqual([]);
    await createPost(writeKey, 'While off', inHours(90), [{ accountId: x }]);
    expect(await deliveries('post.needs_approval')).toHaveLength(1);

    await expect(svc(`select webhook_endpoint_enable($1::uuid, $2::uuid, $3::uuid)`, [EDITOR, zip, hook])).rejects.toThrow('not_allowed');
    await svc(`select webhook_endpoint_enable($1::uuid, $2::uuid, $3::uuid)`, [ADMIN, zip, hook]);
    expect(await svc(`select 1 from alerts where dedupe_key = $1 and resolved_at is null`, [`webhook:${hook}`])).toEqual([]);
    expect(await one<unknown[]>(`select webhook_claim(10) as v`)).toHaveLength(1);
  });

  it('a test event goes to that endpoint; a removed endpoint gets nothing more', async () => {
    await svc(`delete from webhook_deliveries`);
    const id = await one<string>(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid) as v`, [OWNER, zip, quiet]);
    expect((await deliveries('webhook.test'))[0]).toMatchObject({ id, payload: { type: 'webhook.test', businessId: zip, data: { message: 'A test event from Own Your Post.' } } });
    await expect(svc(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid)`, [OTHER, other, quiet])).rejects.toThrow('unknown_endpoint');
    await expect(svc(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid)`, [OTHER, zip, quiet])).rejects.toThrow('not_allowed');

    await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, quiet]);
    expect((await deliveries('webhook.test'))[0]).toMatchObject({ status: 'gave_up' });
    await expect(svc(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, quiet])).rejects.toThrow('unknown_endpoint');
    await expect(svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, quiet])).rejects.toThrow('unknown_endpoint');
  });
});

// Migration 0043: fixes from the review after 0042 reached staging.
describe('hardening (0043)', () => {
  const hold = (on: boolean) => svc(`update workspace_holds set require_owner_approval_for_changes = $2 where workspace_id = $1::uuid`, [zip, on]);
  const addHook = (actor: string, ws: string, id = randomUUID()) =>
    svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/h', array['post.failed'], 'v1.sealed-h')`, [actor, ws, id]).then(() => id);

  it('where the owner must approve, only the owner makes keys, adds addresses or turns one back on', async () => {
    const adminHook = await addHook(ADMIN, zip);
    const adminKey = await makeKey(ADMIN, zip, 'read', 'admin-before-hold');
    await svc(`update webhook_endpoints set disabled_at = now(), disabled_reason = 'test' where id = $1::uuid`, [adminHook]);
    await hold(true);
    try {
      await expect(makeKey(ADMIN, zip, 'read', 'admin-under-hold')).rejects.toThrow('owner_only');
      await expect(addHook(ADMIN, zip)).rejects.toThrow('owner_only');
      await expect(svc(`select webhook_endpoint_enable($1::uuid, $2::uuid, $3::uuid)`, [ADMIN, zip, adminHook])).rejects.toThrow('owner_only');
      expect(await makeKey(OWNER, zip, 'read', 'owner-under-hold')).toMatch(/^[0-9a-f-]{36}$/);
      await addHook(OWNER, zip);
      await svc(`select webhook_endpoint_enable($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, adminHook]);
      // Taking access away stays open to an admin.
      await svc(`select api_key_revoke($1::uuid, $2::uuid, $3::uuid)`, [ADMIN, zip, adminKey]);
      await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [ADMIN, zip, adminHook]);
    } finally {
      await hold(false);
    }
    await makeKey(ADMIN, zip, 'read', 'admin-after-hold');
  });

  it('a claim is live only while it is current, its lock holds, and its address is neither removed nor turned off', async () => {
    await svc(`delete from webhook_deliveries`);
    const h = await addHook(OWNER, zip);
    await svc(`update webhook_endpoints set events = array['post.failed', 'post.published'] where id = $1::uuid`, [h]);
    const live = (id: string, claim: string) => one<boolean>(`select webhook_claim_live($1::uuid, $2::uuid) as v`, [id, claim]);

    await svc(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, h]);
    let [c] = await one<{ id: string; claim: string }[]>(`select webhook_claim(10) as v`);
    expect(await live(c!.id, c!.claim)).toBe(true);
    expect(await live(c!.id, randomUUID())).toBe(false);
    await svc(`update webhook_deliveries set locked_until = now() - interval '1 second' where id = $1::uuid`, [c!.id]);
    expect(await live(c!.id, c!.claim)).toBe(false);

    [c] = await one<{ id: string; claim: string }[]>(`select webhook_claim(10) as v`);
    await svc(`update webhook_endpoints set disabled_at = now() where id = $1::uuid`, [h]);
    expect(await live(c!.id, c!.claim)).toBe(false);
    await svc(`update webhook_endpoints set disabled_at = null where id = $1::uuid`, [h]);
    expect(await live(c!.id, c!.claim)).toBe(true);
    await svc(`select webhook_endpoint_remove($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, h]);
    expect(await live(c!.id, c!.claim)).toBe(false);

    await expect(asUser(db, OWNER, (tx) => tx.query(`select webhook_claim_live($1::uuid, $2::uuid)`, [c!.id, c!.claim]))).rejects.toThrow(/permission denied/);
  });

  it('claims each business in turn, so a long queue at one business does not hold up another', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update webhook_endpoints set removed_at = now() where removed_at is null`);
    const busy = await addHook(OWNER, zip);
    const calm = await addHook(OTHER, other);
    await svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      select $1::uuid, 'post.failed', 'busy-' || g, '{}'::jsonb, now() - interval '1 hour' + g * interval '1 second' from generate_series(1, 30) g`, [busy]);
    await svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      select $1::uuid, 'post.failed', 'calm-' || g, '{}'::jsonb, now() - interval '1 minute' from generate_series(1, 2) g`, [calm]);

    const first = await one<{ endpointId: string }[]>(`select webhook_claim(4) as v`);
    expect(first).toHaveLength(4);
    expect(first.filter((d) => d.endpointId === calm)).toHaveLength(2);
    const rest = await one<{ endpointId: string }[]>(`select webhook_claim(50) as v`);
    expect(rest).toHaveLength(28);
    expect(rest.every((d) => d.endpointId === busy)).toBe(true);
  });

  it('takes turns across runs too: the business served longest ago goes first', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update webhook_endpoints set last_claimed_at = null`);
    const busy = (await svc<{ id: string }>(`select id from webhook_endpoints where workspace_id = $1::uuid and removed_at is null limit 1`, [zip]))[0]!.id;
    const calm = (await svc<{ id: string }>(`select id from webhook_endpoints where workspace_id = $1::uuid and removed_at is null limit 1`, [other]))[0]!.id;
    await svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      select $1::uuid, 'post.failed', 'busy2-' || g, '{}'::jsonb, now() - interval '1 hour' + g * interval '1 second' from generate_series(1, 5) g`, [busy]);
    await svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      values ($1::uuid, 'post.failed', 'calm2-1', '{}'::jsonb, now() - interval '1 minute')`, [calm]);
    const firstRun = await one<{ endpointId: string }[]>(`select webhook_claim(1) as v`);
    expect(firstRun.map((d) => d.endpointId)).toEqual([busy]);   // older event, neither served yet
    const secondRun = await one<{ endpointId: string }[]>(`select webhook_claim(1) as v`);
    expect(secondRun.map((d) => d.endpointId)).toEqual([calm]);  // busy was just served
  });

  it('gives back an attempt that was claimed but not sent, only to the holder of the claim', async () => {
    await svc(`delete from webhook_deliveries`);
    const h = (await svc<{ id: string }>(`select id from webhook_endpoints where workspace_id = $1::uuid and removed_at is null limit 1`, [zip]))[0]!.id;
    await svc(`select webhook_send_test($1::uuid, $2::uuid, $3::uuid)`, [OWNER, zip, h]);
    const [c] = await one<{ id: string; claim: string; attempt: number }[]>(`select webhook_claim(10) as v`);
    expect(c!.attempt).toBe(1);
    expect(await one(`select webhook_release($1::uuid, $2::uuid) as v`, [c!.id, randomUUID()])).toBe(false);
    expect(await one(`select webhook_release($1::uuid, $2::uuid) as v`, [c!.id, c!.claim])).toBe(true);
    expect(await svc(`select attempts, locked_until, claim_token from webhook_deliveries where id = $1::uuid`, [c!.id]))
      .toEqual([{ attempts: 0, locked_until: null, claim_token: null }]);
    expect(await one(`select webhook_release($1::uuid, $2::uuid) as v`, [c!.id, c!.claim])).toBe(false);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select webhook_release($1::uuid, $2::uuid)`, [c!.id, c!.claim]))).rejects.toThrow(/permission denied/);
  });
});

// Migration 0044: fairer turns and live-only marks.
describe('turn order (0044)', () => {
  const addHook = (actor: string, ws: string) => {
    const id = randomUUID();
    return svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/t', array['post.failed'], 'v1.sealed-t')`, [actor, ws, id]).then(() => id);
  };
  const due = (endpoint: string, tag: string, ago: string) =>
    svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      values ($1::uuid, 'post.failed', $2, '{}'::jsonb, now() - $3::interval)`, [endpoint, tag, ago]);

  it('a business whose only address is new waits behind one served longer ago', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update webhook_endpoints set removed_at = now() where removed_at is null`);
    const waited = await addHook(OWNER, zip);
    await svc(`update webhook_endpoints set last_claimed_at = now() - interval '1 hour', created_at = now() - interval '1 day' where id = $1::uuid`, [waited]);
    const fresh = await addHook(OTHER, other);   // never claimed, added just now
    await due(waited, 'waited-1', '1 minute');
    await due(fresh, 'fresh-1', '2 minutes');    // older event, but its business only just arrived
    const run = await one<{ endpointId: string }[]>(`select webhook_claim(1) as v`);
    expect(run.map((d) => d.endpointId)).toEqual([waited]);
  });

  it('marks only the live addresses it claimed', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update webhook_endpoints set removed_at = now() where removed_at is null`);
    const claimed = await addHook(OWNER, zip);
    const idle = await addHook(OWNER, zip);
    const gone = await addHook(OWNER, zip);
    await svc(`update webhook_endpoints set removed_at = now() where id = $1::uuid`, [gone]);
    await due(claimed, 'mark-1', '1 minute');
    await one(`select webhook_claim(5) as v`);
    const marks = await svc<{ id: string; marked: boolean }>(
      `select id, last_claimed_at is not null as marked from webhook_endpoints where id = any($1::uuid[])`, [[claimed, idle, gone]]);
    expect(Object.fromEntries(marks.map((m) => [m.id, m.marked]))).toEqual({ [claimed]: true, [idle]: false, [gone]: false });
  });

  it('still checks the role after taking the locks', async () => {
    await svc(`update memberships set role = 'editor' where user_id = $1::uuid and workspace_id = $2::uuid`, [ADMIN, zip]);
    try {
      await expect(makeKey(ADMIN, zip, 'read', 'demoted-admin')).rejects.toThrow('not_allowed');
      await expect(addHook(ADMIN, zip)).rejects.toThrow('not_allowed');
    } finally {
      await svc(`update memberships set role = 'admin' where user_id = $1::uuid and workspace_id = $2::uuid`, [ADMIN, zip]);
    }
    await makeKey(ADMIN, zip, 'read', 'admin-again');
  });
});

describe('turn order survives removing an address (0044)', () => {
  it('a business whose served address was removed keeps its place behind one that waited', async () => {
    await svc(`delete from webhook_deliveries`);
    await svc(`update webhook_endpoints set removed_at = now() where removed_at is null`);
    const add = async (actor: string, ws: string) => {
      const id = randomUUID();
      await svc(`select webhook_endpoint_create($1::uuid, $2::uuid, $3::uuid, 'https://hooks.example.test/r', array['post.failed'], 'v1.sealed-r')`, [actor, ws, id]);
      await svc(`update webhook_endpoints set created_at = now() - interval '1 day' where id = $1::uuid`, [id]);
      return id;
    };
    const servedOld = await add(OWNER, zip);
    const servedNew = await add(OWNER, zip);
    const waiting = await add(OTHER, other);
    await svc(`update webhook_endpoints set last_claimed_at = now() where id = $1::uuid`, [servedOld]);   // zip was just served
    await svc(`update webhook_endpoints set last_claimed_at = now() - interval '1 hour' where id = $1::uuid`, [waiting]);
    await svc(`update webhook_endpoints set removed_at = now() where id = $1::uuid`, [servedOld]);
    await svc(`insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload, next_attempt_at)
      values ($1::uuid, 'post.failed', 'zip-r', '{}'::jsonb, now() - interval '5 minutes'), ($2::uuid, 'post.failed', 'other-r', '{}'::jsonb, now() - interval '1 minute')`,
      [servedNew, waiting]);
    const run = await one<{ endpointId: string }[]>(`select webhook_claim(1) as v`);
    expect(run.map((d) => d.endpointId)).toEqual([waiting]);
  });
});
