// The engine's SQL functions on a real Postgres (PGlite), called as the service role, plus a smaller chaos run.
import { asAnon, asService, asUser, createTestDb, type TestDb } from '@sentstamp/db/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { PgStore, type Rpc } from './pg-store';
import { judge, PgSimStore, runChaos, simId } from './sim';
import { derivePostStatus, TARGET_STATUSES, transitionPairs, type TargetStatus } from './states';
import { newTarget } from './target';

/** A test database whose engine_now() reads a clock the test sets. Production engine_now() is now(). */
async function engineDb() {
  const db = await createTestDb();
  await db.exec(`
    create table sim_clock (ms bigint not null);
    insert into sim_clock values (0);
    create or replace function engine_now() returns timestamptz language sql stable as $$ select engine_ts(ms) from sim_clock $$;
  `);
  const rpc: Rpc = async (fn, args) => {
    const keys = Object.keys(args);
    const values = keys.map((k) => {
      const v = args[k];
      return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
    });
    const text = `select * from ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    return asService(db, async (tx) => (await tx.query<{ r: unknown }>(text, values)).rows.map((x) => x.r));
  };
  const store = new PgSimStore(rpc, async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows);
  const setClock = async (ms: number) => {
    await db.query('update sim_clock set ms = $1', [ms]);
  };
  return { db, rpc, store, setClock };
}

let db: TestDb;
let rpc: Rpc;
let store: PgSimStore;
let setClock: (ms: number) => Promise<void>;

beforeAll(async () => {
  ({ db, rpc, store, setClock } = await engineDb());
});

const T0 = Date.UTC(2026, 10, 2, 9);
let seq = 100_000;
async function seedOne(patch: Partial<Parameters<typeof newTarget>[0]> = {}) {
  const n = ++seq;
  const ws = simId(1, n);
  const acct = simId(2, n);
  await store.seedAccount({ id: acct, workspaceId: ws, workspaceName: 'Night Owl', platform: 'bluesky', handle: 'nightowl', status: 'active', tokenExpiresAt: null });
  const t = newTarget({ id: simId(4, n), postId: simId(3, n), workspaceId: ws, accountId: acct, caption: `Week ${n} picks`, postType: 'text', scheduledAt: T0, ...patch });
  await store.seedTarget(t);
  return t;
}
const SYS = { kind: 'system' as const };

describe('engine SQL functions', () => {
  it('the transition table matches states.ts exactly', async () => {
    const rows = (await db.query<{ f: string; t: string }>('select from_status::text f, to_status::text t from engine_transitions()')).rows;
    expect(rows.map((r) => `${r.f}>${r.t}`).sort()).toEqual(transitionPairs().map(([f, t]) => `${f}>${t}`).sort());
  });

  it('derived post status matches states.ts for every pair of target statuses', async () => {
    const combos: TargetStatus[][] = [[], ...TARGET_STATUSES.map((s) => [s]), ...TARGET_STATUSES.flatMap((a) => TARGET_STATUSES.map((b) => [a, b]))];
    const res = await db.query<{ i: number; s: string }>(
      `select i::int as i, engine_derive_post_status(array(select jsonb_array_elements_text(c))::target_status[])::text as s
       from jsonb_array_elements($1::jsonb) with ordinality as x(c, i)`, [JSON.stringify(combos)]);
    expect(res.rows).toHaveLength(combos.length);
    for (const r of res.rows) {
      const c = combos[r.i - 1]!;
      expect([c, r.s]).toEqual([c, derivePostStatus(c)]);
    }
  });

  it('claims once, only when due by the database clock, and logs the transition', async () => {
    const t = await seedOne({ scheduledAt: T0 + 60_000 });
    await setClock(T0);
    expect(await store.claim(t.id, 0, 'a', 300_000)).toBeNull();          // not due
    await setClock(T0 + 60_000);
    expect(await store.claim(t.id, 1, 'a', 300_000)).toBeNull();          // wrong generation
    const c = await store.claim(t.id, 0, 'a', 300_000);
    expect(c).toMatchObject({ status: 'publishing', claimToken: 'a', attemptCount: 1, leaseUntil: T0 + 360_000, attemptStartedAt: T0 + 60_000 });
    expect(await store.claim(t.id, 0, 'b', 300_000)).toBeNull();          // already claimed
    const post = (await db.query<{ status: string }>('select status::text as status from posts where id = $1', [t.postId])).rows[0];
    expect(post?.status).toBe('publishing');
    const log = (await db.query<{ to_status: string }>('select to_status::text from state_transitions where target_id = $1', [t.id])).rows;
    expect(log).toEqual([{ to_status: 'publishing' }]);
  });

  it('compare-and-set refuses a stale claim token and an illegal transition', async () => {
    const t = await seedOne();
    await setClock(T0);
    await store.claim(t.id, 0, 'mine', 300_000);
    expect(await store.update(t.id, { status: 'publishing', claimToken: 'someone-else' }, 'published', {}, 'x', SYS)).toBeNull();
    await expect(store.update(t.id, { status: 'publishing' }, 'draft', {}, 'x', SYS)).rejects.toThrow(/illegal_transition/);
    const u = await store.update(t.id, { status: 'publishing', claimToken: 'mine' }, 'published',
      { platformPostId: 'bsky_1', permalink: 'https://example.invalid/p', confirmation: 'read_back', publishedAt: T0, claimToken: null, leaseUntil: null }, 'ok', SYS);
    expect(u).toMatchObject({ status: 'published', platformPostId: 'bsky_1', confirmation: 'read_back', publishedAt: T0, claimToken: null, leaseUntil: null });
  });

  it('stores an assisted account without a token and records an owner-marked post', async () => {
    const n = ++seq;
    const acct = simId(2, n);
    await store.seedAccount({ id: acct, workspaceId: simId(1, n), workspaceName: 'Night Owl', platform: 'x', handle: 'nightowl', status: 'active', tokenExpiresAt: null, publishMode: 'assisted' });
    expect(await store.getAccount(acct)).toMatchObject({ publishMode: 'assisted' });
    await expect(db.query(`update social_accounts set publish_mode = 'auto' where id = $1`, [acct])).rejects.toThrow(/social_accounts_token_needed/);
    const t = newTarget({ id: simId(4, n), postId: simId(3, n), workspaceId: simId(1, n), accountId: acct, caption: 'Week picks', postType: 'text', scheduledAt: T0 });
    await store.seedTarget(t);
    await store.update(t.id, { status: 'scheduled' }, 'awaiting_owner', {}, 'owner posts it', SYS);
    const u = await store.update(t.id, { status: 'awaiting_owner' }, 'published',
      { permalink: 'https://x.com/nightowl/status/1', confirmation: 'owner_marked', publishedAt: T0 }, 'owner marked it posted', { kind: 'user' as const });
    expect(u).toMatchObject({ status: 'published', confirmation: 'owner_marked', permalink: 'https://x.com/nightowl/status/1' });
    const post = (await db.query<{ status: string }>('select status::text as status from posts where id = $1', [t.postId])).rows[0];
    expect(post?.status).toBe('published');
  });

  it('round-trips every engine field the patch can set', async () => {
    const t = await seedOne();
    const err = { class: 'user_fixable' as const, code: 'fake.token_expired', message: 'Bluesky disconnected this account.', action: 'Reconnect it.', affectsAccount: true };
    const u = await store.update(t.id, { status: 'scheduled' }, 'at_risk', {
      dueAt: T0 + 5, failures: 2, rerenders: 1, retryDeadline: T0 + 7, nextCheckAt: T0 + 9, checkDeadline: T0 + 11, pollCount: 3,
      lastError: err, alertedAt: T0 + 13, preflightAt: T0 + 15, quotaMoves: 1, jobSeq: 4, jobDueAt: T0 + 17, jobRunId: 'run_9',
      media: [{ assetId: 'a', specKey: 'k', url: 'u', mime: 'image/jpeg', width: 1, height: 1, bytes: 1 }],
    }, 'test', SYS);
    expect(u).toMatchObject({
      status: 'at_risk', dueAt: T0 + 5, failures: 2, rerenders: 1, retryDeadline: T0 + 7, nextCheckAt: T0 + 9, checkDeadline: T0 + 11,
      pollCount: 3, lastError: err, alertedAt: T0 + 13, preflightAt: T0 + 15, quotaMoves: 1, jobSeq: 4, jobDueAt: T0 + 17, jobRunId: 'run_9',
    });
    expect(u?.media).toHaveLength(1);
    const cleared = await store.update(t.id, { status: 'at_risk' }, null, { lastError: null, nextCheckAt: null }, 'test', SYS);
    expect(cleared).toMatchObject({ lastError: null, nextCheckAt: null });
  });

  it('refuses to write fields the engine must not touch, such as disclosure', async () => {
    const t = await seedOne();
    await expect(rpc('engine_update_target', {
      p_id: t.id, p_expect: { status: 'scheduled' }, p_to: null, p_patch: { disclosure: { is_ai_generated: true } },
      p_reason: 'x', p_actor_kind: 'system', p_actor_id: null,
    })).rejects.toThrow(/not writable/);
  });

  it('opens one alert per key, refreshes it, resolves it', async () => {
    const t = await seedOne();
    await setClock(T0);
    const input = { workspaceId: t.workspaceId, accountId: t.accountId, targetId: null, dedupeKey: `account:${t.accountId}`, severity: 'red' as const, code: 'c', message: '1 post is waiting.', action: 'Reconnect it.' };
    const a = await store.openAlert(input);
    const b = await store.openAlert({ ...input, message: '2 posts are waiting.' });
    expect(a.created).toBe(true);
    expect(b).toMatchObject({ created: false, alert: { id: a.alert.id, message: '2 posts are waiting.' } });
    await store.markNotified(a.alert.id);
    expect((await store.listOpenAlerts(t.workspaceId))[0]).toMatchObject({ notifiedAt: T0 });
    expect(await store.resolveAlerts({ dedupeKey: input.dedupeKey })).toBe(1);
    expect(await store.listOpenAlerts(t.workspaceId)).toEqual([]);
    expect((await store.openAlert(input)).created).toBe(true);   // a new problem opens a new alert
  });

  it('token buckets take from all or none and refill with the database clock', async () => {
    await setClock(T0);
    const rules = [{ key: 'account:z:posts', capacity: 2, refillPerMs: 1 / 1000 }, { key: 'app:z:posts', capacity: 1, refillPerMs: 1 / 10_000 }];
    expect(await store.takeTokens(rules)).toEqual({ ok: true });
    expect(await store.takeTokens(rules)).toEqual({ ok: false, waitMs: 10_000 });
    const acct = (await db.query<{ tokens: number }>(`select tokens from rate_buckets where key = 'account:z:posts'`)).rows[0];
    expect(acct?.tokens).toBe(1);
    await setClock(T0 + 10_000);
    expect(await store.takeTokens(rules)).toEqual({ ok: true });
  });

  it('only the service role can call the engine functions or read the engine view', async () => {
    const t = await seedOne();
    await expect(asAnon(db, (tx) => tx.query('select engine_get_target($1)', [t.id]))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, simId(9, 1), (tx) => tx.query('select engine_claim($1, 0, $2, 1000)', [t.id, 'x']))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, simId(9, 1), (tx) => tx.query('select * from engine_targets'))).rejects.toThrow(/permission denied/);
  });

  it('works through the plain PgStore', async () => {
    const plain = new PgStore(rpc);
    const t = await seedOne();
    expect((await plain.getTarget(t.id))?.caption).toBe(t.caption);
    expect((await plain.getAccount(t.accountId))?.handle).toBe('nightowl');
    await setClock(T0 + 123);
    expect(await plain.now()).toBe(T0 + 123);
  });
});

describe('chaos on Postgres', () => {
  it('120 posts across 12 accounts end with zero lost and zero duplicates (quota moves are covered by the in-memory run)', async () => {
    const pg = await engineDb();
    const report = await runChaos(pg.store, {
      seed: 7, posts: 120, accounts: 12, spreadHours: 6, runDays: 1, tightQuotaAccounts: 0, restarts: 3,
    }, pg.setClock);
    const v = judge(report);
    expect(report.unexpectedErrors.map((e) => e.split('\n').slice(0, 4).join(' | '))).toEqual([]);
    expect(report.snapshot.targets).toHaveLength(120);
    expect(v.lost).toEqual([]);
    expect(v.duplicates).toBe(0);
    expect(v.ghosts).toEqual([]);
    expect(v.missing).toEqual([]);
    expect(v.early).toEqual([]);
    expect(v.silentFailures).toEqual([]);
    expect(Object.values(report.crashes).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
  }, 600_000);
});
