import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVICE_ONLY_TABLES } from './index.ts';
import { asAnon, asService, asUser, createTestDb, type TestDb, type Tx } from './testing.ts';

// Readable by workspace owner/admin or org owner only, never by a plain member.
// push_subscriptions: only the person who subscribed (The owner in these seeds) sees their row.
const OWNER_ONLY = ['audit_log', 'usage_counters', 'org_owners', 'push_subscriptions'];
const SERVICE_ONLY: readonly string[] = SERVICE_ONLY_TABLES;

type Keys = Map<string, Set<string>>;
type Org = ReturnType<typeof newOrg>;

const U = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };

function newOrg(tag: string, owner: string, extra: [string, string][] = []) {
  return {
    tag, owner, extra,
    org: randomUUID(), ws: randomUUID(), acct: randomUUID(), asset: randomUUID(), post: randomUUID(),
    target: randomUUID(), link: randomUUID(), run: randomUUID(), ep: randomUUID(),
    show: randomUUID(), slide: randomUUID(), format: randomUUID(), cache: randomUUID(), mcp: randomUUID(), conn: randomUUID(), rc: randomUUID(),
  };
}

// One row (at least) in every public table for this org/workspace. Test values only.
function seedSql(o: Org): string {
  const { tag, owner, org, ws, acct, asset, post, target, link, run, ep, show, slide, format, cache, mcp, conn, rc } = o;
  const members = [[owner, 'owner'], ...o.extra].map(([u, r]) => `('${u}', '${ws}', '${r}')`).join(', ');
  return `
    insert into organizations (id, name) values ('${org}', 'Org ${tag}');
    insert into workspaces (id, org_id, name, timezone) values ('${ws}', '${org}', 'WS ${tag}', 'America/New_York');
    insert into memberships (user_id, workspace_id, role) values ${members};
    insert into org_owners (user_id, org_id) values ('${owner}', '${org}');
    insert into workspace_holds (workspace_id) values ('${ws}');
    insert into social_accounts (id, workspace_id, platform, platform_account_id, account_type, token_ref)
      values ('${acct}', '${ws}', 'instagram', 'ig-${tag}', 'business', 'vault:test-${tag}');
    insert into quota_state (scope, bucket, used, source) values ('account:${acct}', 'ig.content_publishing_24h', 1, 'counted');
    insert into brand_profiles (workspace_id) values ('${ws}');
    insert into brand_facts (workspace_id, kind, label, value, source) values ('${ws}', 'product', 'Box', 'Monthly box', 'owner');
    insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, source)
      values ('${asset}', '${ws}', '${ws}/a.jpg', '00', 'image/jpeg', 'upload');
    insert into media_renditions (asset_id, spec_key, status) values ('${asset}', 'instagram.image.4x5', 'ready');
    insert into posts (id, workspace_id, author_kind, author_id, base_caption) values ('${post}', '${ws}', 'user', '${owner}', 'hello ${tag}');
    insert into post_media (post_id, asset_id, position) values ('${post}', '${asset}', 0);
    insert into media_proposals (workspace_id, asset_id, post_id) values ('${ws}', '${asset}', '${post}');
    insert into post_targets (id, post_id, account_id) values ('${target}', '${post}', '${acct}');
    insert into publish_attempts (target_id, generation, idempotency_key) values ('${target}', 0, 'k-${tag}');
    insert into state_transitions (target_id, to_status, actor_kind) values ('${target}', 'draft', 'system');
    insert into approvals (workspace_id, subject_type, subject_id) values ('${ws}', 'post', '${post}');
    insert into client_approval_links (workspace_id, token_hash, subject_ids, expires_at, created_by)
      values ('${ws}', 'link-hash-${tag}', array['${post}']::uuid[], now() + interval '1 day', '${owner}');
    insert into queue_slots (account_id, weekday, local_time) values ('${acct}', 1, '09:00');
    insert into metrics_snapshots (target_id, captured_at, metric, value, source_field) values ('${target}', now(), 'views', 10, 'plays');
    insert into result_reads (target_id, read_at, outcome) values ('${target}', now(), 'read');
    insert into account_metrics_daily (account_id, date, metrics, source_fields) values ('${acct}', current_date, '{}', '{}');
    insert into raw_api_responses (account_id, endpoint, body, expires_at) values ('${acct}', '/me', '{}', now() + interval '30 days');
    insert into links (id, target_id, slug, destination) values ('${link}', '${target}', 'slug-${tag}', 'https://example.com');
    insert into link_clicks (link_id, device) values ('${link}', 'mobile');
    insert into policies (workspace_id, action_type, level) values ('${ws}', 'draft_post', 'suggest');
    insert into agent_runs (id, workspace_id, kind, trigger, status) values ('${run}', '${ws}', 'on_demand', 'test', 'done');
    insert into agent_steps (run_id, seq) values ('${run}', 1);
    insert into agent_proposals (run_id, workspace_id, kind, payload, rationale) values ('${run}', '${ws}', 'draft', '{}', 'test');
    insert into agent_memory (workspace_id, kind, content) values ('${ws}', 'note', '{}');
    insert into audit_log (org_id, workspace_id, actor_kind, action)
      values ('${org}', '${ws}', 'system', 'seed'), ('${org}', null, 'system', 'seed.org');
    insert into api_keys (id, workspace_id, label, key_sha256, prefix, scope, created_by)
      values ('${ep}', '${ws}', 'key ${tag}', md5('api-${tag}') || md5('api2-${tag}'), 'sst_${tag}abc', 'read', '${owner}');
    insert into api_key_usage (key_id, minute) values ('${ep}', date_trunc('minute', now()));
    insert into webhook_endpoints (id, workspace_id, url, events, secret_ciphertext, created_by)
      values ('${ep}', '${ws}', 'https://example.com/hook', '{post.published}', 'v1.sealed-${tag}', '${owner}');
    insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload) values ('${ep}', 'post.published', 'seed', '{}');
    insert into usage_counters (org_id, period, metric, value) values ('${org}', '2026-10-01', 'workspaces', 1);
    insert into alerts (workspace_id, account_id, target_id, dedupe_key, severity, code, message, action, created_at, updated_at)
      values ('${ws}', '${acct}', '${target}', 'target:${target}', 'red', 'fake.rejected', 'A post failed.', 'Press Retry.', now(), now());
    insert into rate_buckets (key, tokens, updated_at) values ('account:${acct}:posts', 1, now());
    insert into engine_config (key, value) values ('test_${tag}', 'x');
    insert into waitlist (name, email) values ('Seed ${tag}', 'seed-${tag}@example.test');
    insert into account_secrets (account_id, ciphertext) values ('${acct}', 'v1.sealed-${tag}');
    insert into platform_apps (provider, app_id, secret_ciphertext) values ('seed_${tag}', '123456', 'v1.sealed-${tag}');
    insert into mastodon_apps (host, redirect_uri, client_id, secret_ciphertext) values (lower('seed-${tag}.mastodon.example'), 'https://app.example.test/cb', 'client-${tag}', 'v1.sealed-${tag}');
    insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ('${owner}', 'https://push.example.test/${tag}', 'p', 'a');
    insert into feed_keys (label, key_sha256, workspace_ids) values ('feed ${tag}', md5('${tag}') || md5('${tag}x'), array['${ws}']::uuid[]);
    insert into slideshow_brands (workspace_id, product_name) values ('${ws}', 'Brand ${tag}');
    insert into slideshow_formats (id, workspace_id, name, niche, kind, summary, slide_roles)
      values ('${format}', '${ws}', 'Format ${tag}', 'general', 'listicle', 'A format', '[]');
    insert into slideshows (id, workspace_id, format_name, title) values ('${show}', '${ws}', 'Format ${tag}', 'Show ${tag}');
    insert into slideshow_slides (id, slideshow_id, workspace_id, position, body)
      values ('${slide}', '${show}', '${ws}', 0, 'A slide');
    insert into slideshow_research_cache (id, workspace_id, query_key, payload)
      values ('${cache}', '${ws}', 'q-${tag}', '{"posts":[]}');
    insert into slideshow_model_keys (workspace_id, provider, ciphertext, last4)
      values ('${ws}', 'anthropic', 'v1.sealed-${tag}', 'wxyz');
    insert into slideshow_mcp_tokens (id, user_id, workspace_id, token_hash, prefix)
      values ('${mcp}', '${owner}', '${ws}', md5('mcp-${tag}') || md5('mcp2-${tag}'), 'ssm_${tag}');
    insert into post_series (workspace_id, frequency, max_count, tz, anchor_at, caption, targets, set_by)
      values ('${ws}', 'weekly', 4, 'America/New_York', now() + interval '1 day', 'hello ${tag}', '[]', '${owner}');
    insert into post_submissions (workspace_id, submission_key, created_by) values ('${ws}', gen_random_uuid(), '${owner}');
    insert into people (workspace_id, name, handles) values ('${ws}', 'Person ${tag}', '{"x": "person_${tag}"}');
    insert into post_follow_ups (post_id, workspace_id, body) values ('${post}', '${ws}', 'Link ${tag}');
    insert into follow_up_sends (target_id, post_id, workspace_id, status, first_due_at, due_at) values ('${target}', '${post}', '${ws}', 'sent', now(), now());
    with f as (insert into rss_feeds (workspace_id, url, account_ids, added_by)
      values ('${ws}', 'https://example.com/${tag}.xml', array['${acct}']::uuid[], '${owner}') returning id)
    insert into rss_items (feed_id, workspace_id, item_key, title) select id, '${ws}', 'item-${tag}', 'Item ${tag}' from f;
    insert into email_connections (id, workspace_id, email_origin, key_id, email_brand_name, email_list_name, status)
      values ('${conn}', '${ws}', 'https://mail.example.test', 'oyrk_seed${tag}xxxxxx', 'Brand ${tag}', 'List ${tag}', 'active');
    insert into email_connection_secrets (connection_id, ciphertext) values ('${conn}', 'v1.sealed-${tag}');
    insert into reply_campaigns (id, workspace_id, target_id, connection_id, mode, offer) values ('${rc}', '${ws}', '${target}', '${conn}', 'link', '{"title":"Menu"}');
    with e as (insert into reply_comment_events (provider_account_id, comment_id, media_id, actor_hash)
      values ('1${tag === 'a' ? 1 : 2}', '9${tag === 'a' ? 1 : 2}', '8${tag === 'a' ? 1 : 2}', md5('${tag}') || md5('${tag}x')) returning id)
    insert into reply_dispatches (campaign_id, workspace_id, target_id, revision, event_id, provider_account_id, comment_id, actor_hash, comment_created_at, message_text)
      select '${rc}', '${ws}', '${target}', 1, id, '1', '9${tag}', md5('${tag}') || md5('${tag}x'), now(), 'hi' from e;
  `;
}

let db: TestDb;
let pkCols: Map<string, string[]>;
const A = newOrg('a', U.a, [[U.c, 'viewer'], [U.d, 'client_viewer']]);
const B = newOrg('b', U.b);
let keysA: Keys;
let keysB: Keys;

// Primary-key values of every visible row per table, as the caller of tx.
async function snapshot(tx: Tx): Promise<Keys> {
  const out: Keys = new Map();
  for (const [table, cols] of pkCols) {
    const expr = cols.map((c) => `${c}::text`).join(`, `);
    // A table the role holds no grant on at all, not even on one column (feed_keys), reads as empty here;
    // asking would abort the transaction. A grant on any column means the table is read like the rest.
    const may = await tx.query<{ ok: boolean }>(`select has_any_column_privilege(current_user, 'public.${table}', 'select') as ok`);
    if (!may.rows[0]?.ok) {
      out.set(table, new Set());
      continue;
    }
    const { rows } = await tx.query<{ k: string }>(`select concat_ws('|', ${expr}) as k from ${table}`);
    out.set(table, new Set(rows.map((r) => r.k)));
  }
  return out;
}

const minus = (x: Keys, y: Keys): Keys =>
  new Map([...x].map(([t, s]) => [t, new Set([...s].filter((k) => !y.get(t)?.has(k)))]));

const count = (s: Set<string> | undefined) => s?.size ?? 0;
const overlap = (s: Set<string> | undefined, t: Set<string> | undefined) => [...(s ?? [])].filter((k) => t?.has(k)).length;
const covers = (s: Set<string> | undefined, t: Set<string> | undefined) => [...(t ?? [])].every((k) => s?.has(k));

// Rolls back whatever fn did, so destructive checks leave the seed intact.
async function rolledBack(fn: (tx: Tx) => Promise<unknown>) {
  const sentinel = new Error('rollback');
  await expect(asService(db, async (tx) => { await fn(tx); throw sentinel; })).rejects.toBe(sentinel);
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(
    `insert into auth.users (id, email) values ${Object.entries(U).map(([n, id]) => `('${id}', '${n}@example.test')`).join(', ')}`,
  );
  const { rows } = await db.query<{ t: string; cols: string[] }>(`
    select c.relname as t, array_agg(a.attname::text order by k.ord) as cols
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    left join pg_index i on i.indrelid = c.oid and i.indisprimary
    left join lateral unnest(i.indkey) with ordinality k(attnum, ord) on true
    left join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
    where n.nspname = 'public' and c.relkind = 'r'
    group by c.relname order by c.relname`);
  pkCols = new Map(rows.map((r) => [r.t, r.cols.filter(Boolean)]));
  await asService(db, (tx) => tx.exec(seedSql(A)));
  keysA = await asService(db, snapshot);
  await asService(db, (tx) => tx.exec(seedSql(B)));
  keysB = minus(await asService(db, snapshot), keysA);
});

afterAll(async () => {
  await db?.close();
});

describe('catalog', () => {
  it('every public table has RLS enabled and forced', async () => {
    const { rows } = await db.query<{ relname: string; on: boolean; forced: boolean }>(`
      select c.relname, c.relrowsecurity as on, c.relforcerowsecurity as forced
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    expect(rows.length).toBeGreaterThanOrEqual(34);
    expect(rows.filter((r) => !r.on || !r.forced).map((r) => r.relname)).toEqual([]);
  });

  it('every public table has a primary key and seed rows for both orgs', () => {
    const bad = [...pkCols].filter(([t, cols]) => cols.length === 0 || !count(keysA.get(t)) || !count(keysB.get(t)));
    expect(bad.map(([t]) => t)).toEqual([]);
  });
});

describe('workspace isolation, every table', () => {
  it('service role sees both orgs', async () => {
    const seen = await asService(db, snapshot);
    const bad = [...pkCols.keys()].filter((t) => !covers(seen.get(t), keysA.get(t)) || !covers(seen.get(t), keysB.get(t)));
    expect(bad).toEqual([]);
  });

  it.each([
    ['A', U.a, () => keysA, () => keysB],
    ['B', U.b, () => keysB, () => keysA],
  ])('owner %s sees all own rows and none of the other org', async (_n, user, own, other) => {
    const seen = await asUser(db, user, snapshot);
    const bad: string[] = [];
    for (const t of pkCols.keys()) {
      if (overlap(seen.get(t), other().get(t))) bad.push(`${t}: leaks other org`);
      if (SERVICE_ONLY.includes(t)) {
        if (count(seen.get(t))) bad.push(`${t}: service-only table readable`);
      } else if (!covers(seen.get(t), own().get(t))) bad.push(`${t}: own rows missing`);
    }
    expect(bad).toEqual([]);
  });

  it('viewer C reads member tables in WS-A only, nothing owner-only', async () => {
    const seen = await asUser(db, U.c, snapshot);
    const bad: string[] = [];
    for (const t of pkCols.keys()) {
      const s = seen.get(t);
      if (overlap(s, keysB.get(t))) bad.push(`${t}: leaks WS-B`);
      if (t === 'memberships') {
        if ([...(s ?? [])].join() !== `${U.c}|${A.ws}`) bad.push(`${t}: expected own row only`);
      } else if (SERVICE_ONLY.includes(t) || OWNER_ONLY.includes(t)) {
        if (count(s)) bad.push(`${t}: readable by viewer`);
      } else if (!covers(s, keysA.get(t))) bad.push(`${t}: WS-A rows missing`);
    }
    expect(bad).toEqual([]);
  });

  it.each([
    ['client_viewer D', (fn: (tx: Tx) => Promise<Keys>) => asUser(db, U.d, fn)],
    ['anon', (fn: (tx: Tx) => Promise<Keys>) => asAnon(db, fn)],
  ])('%s reads nothing', async (_n, run) => {
    const seen = await run(snapshot);
    expect([...seen].filter(([, s]) => s.size).map(([t]) => t)).toEqual([]);
  });

  it('a stranger with a valid login reads nothing', async () => {
    const seen = await asUser(db, randomUUID(), snapshot);
    expect([...seen].filter(([, s]) => s.size).map(([t]) => t)).toEqual([]);
  });
});

describe('client writes', () => {
  const insertDraft = (ws: string, author: string, status = 'draft') =>
    `insert into posts (workspace_id, author_kind, author_id, status, base_caption)
     values ('${ws}', 'user', '${author}', '${status}', 'x') returning id`;

  it('owner A can insert a draft in WS-A', async () => {
    const res = await asUser(db, U.a, (tx) => tx.query(insertDraft(A.ws, U.a)));
    expect(res.rows).toHaveLength(1);
  });

  it('viewer C can read WS-A posts but cannot insert', async () => {
    const { rows } = await asUser(db, U.c, (tx) => tx.query<{ id: string }>(`select id from posts`));
    expect(rows.map((r) => r.id)).toContain(A.post);
    await expect(asUser(db, U.c, (tx) => tx.query(insertDraft(A.ws, U.c)))).rejects.toThrow(/row-level security/);
  });

  it('A cannot insert into WS-B, as someone else, or past draft', async () => {
    await expect(asUser(db, U.a, (tx) => tx.query(insertDraft(B.ws, U.a)))).rejects.toThrow(/row-level security/);
    await expect(asUser(db, U.a, (tx) => tx.query(insertDraft(A.ws, U.c)))).rejects.toThrow(/row-level security/);
    await expect(asUser(db, U.a, (tx) => tx.query(insertDraft(A.ws, U.a, 'scheduled')))).rejects.toThrow(/row-level security/);
  });

  it('client_viewer D and anon cannot insert', async () => {
    await expect(asUser(db, U.d, (tx) => tx.query(insertDraft(A.ws, U.d)))).rejects.toThrow(/row-level security/);
    await expect(asAnon(db, (tx) => tx.query(insertDraft(A.ws, U.a)))).rejects.toThrow(/row-level security/);
  });

  it('members cannot update or delete posts directly', async () => {
    const res = await asUser(db, U.a, async (tx) => [
      await tx.query(`update posts set base_caption = 'changed' where id = '${A.post}'`),
      await tx.query(`delete from posts where id = '${A.post}'`),
    ]);
    expect(res.map((r) => r.affectedRows)).toEqual([0, 0]);
  });

  it('API roles cannot truncate', async () => {
    await expect(asUser(db, U.a, (tx) => tx.exec('truncate posts cascade'))).rejects.toThrow(/permission denied/);
  });
});

describe('secret columns', () => {
  it.each([
    ['social_accounts', 'token_ref'],
  ])('%s.%s is not selectable by authenticated or anon', async (table, col) => {
    await expect(asUser(db, U.a, (tx) => tx.query(`select ${col} from ${table}`))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, U.a, (tx) => tx.query(`select * from ${table}`))).rejects.toThrow(/permission denied/);
    await expect(asAnon(db, (tx) => tx.query(`select ${col} from ${table}`))).rejects.toThrow(/permission denied/);
    const { rows } = await asUser(db, U.a, (tx) => tx.query(`select id from ${table}`));
    expect(rows.length).toBeGreaterThan(0);
    const svc = await asService(db, (tx) => tx.query(`select ${col} from ${table}`));
    expect(svc.rows.length).toBeGreaterThan(0);
  });
});

describe('append-only guards (service role)', () => {
  it.each([
    ['audit_log', 'action'],
    ['publish_attempts', 'error_code'],
    ['state_transitions', 'reason'],
  ])('%s rejects update and delete', async (t, col) => {
    await expect(asService(db, (tx) => tx.query(`update ${t} set ${col} = ${col}`))).rejects.toThrow(/append-only/);
    await expect(asService(db, (tx) => tx.query(`delete from ${t}`))).rejects.toThrow(/append-only/);
  });

  it('metrics_snapshots rejects update, allows retention delete', async () => {
    await expect(asService(db, (tx) => tx.query(`update metrics_snapshots set value = 0`))).rejects.toThrow(/append-only/);
    await rolledBack(async (tx) => {
      const res = await tx.query(`delete from metrics_snapshots`);
      expect(res.affectedRows).toBeGreaterThan(0);
    });
  });
});
