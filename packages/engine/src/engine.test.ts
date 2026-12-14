// One scripted test per path through the engine. The chaos test covers them mixed together at volume.
import { FakeConnector, idempotencyKey, type AccountBehavior, type Fault, type Platform } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { PublishEngine, type CrashPoint } from './engine';
import { YOUR_TURN } from './alerts';
import { MemoryStore } from './memory-store';
import { newTarget } from './target';
import type { Alert, EngineAccount, JobQueue, PublishJob } from './types';

const T0 = Date.UTC(2026, 10, 2, 9, 0);
const MIN = 60_000;

async function setup(o: { platform?: Platform; assisted?: boolean; behavior?: Partial<AccountBehavior>; config?: ConstructorParameters<typeof PublishEngine>[0]['config'] } = {}) {
  let now = T0;
  const store = new MemoryStore(() => now);
  const conn = new FakeConnector({ platform: o.platform ?? 'instagram', seed: 7, behavior: o.behavior, now: () => now });
  const jobs: { job: PublishJob; runAt: number; key: string; done: boolean }[] = [];
  const queue: JobQueue = {
    enqueue: async (job, runAt, key) => {
      jobs.push({ job, runAt, key, done: false });
      return key;
    },
    isLive: async (id) => jobs.some((j) => j.key === id && !j.done),
  };
  const sent: Alert[] = [];
  let crashAt: CrashPoint | null = null;
  let tok = 0;
  const engine = new PublishEngine({
    store, queue, connector: () => conn,
    credentials: (a) => ({ accountId: a.id, accessToken: async () => 'test-token' }),
    notifier: { send: async (a) => { sent.push(a); return true; } },
    rng: () => 0.5,
    newToken: () => `tok${++tok}`,
    config: o.config,
    hooks: {
      crashPoint: (at) => {
        if (crashAt === at) {
          crashAt = null;
          throw Object.assign(new Error(`crash at ${at}`), { fatal: true });
        }
      },
      onError: (e) => { throw e; },
    },
  });
  const account: EngineAccount = {
    id: 'acct', workspaceId: 'ws', workspaceName: "Pine Hill Pottery", platform: conn.capabilities().platform, handle: 'pinehillpottery', status: 'active', tokenExpiresAt: null,
    ...(o.assisted ? { publishMode: 'assisted' as const } : {}),
  };
  await store.seedAccount(account);
  let n = 0;
  const media = o.platform && o.platform !== 'instagram' ? [] : [await conn.prepareMedia('asset1', 'feed_image')];
  const postType = media.length ? 'feed_image' as const : 'text' as const;

  return {
    store, conn, engine, sent, jobs, account,
    get now() { return now; },
    crashNext(at: CrashPoint) { crashAt = at; },
    async add(atOffsetMs = 5 * MIN, extra: Parameters<typeof newTarget>[0] extends infer P ? Partial<P> : never = {}) {
      const id = `t${++n}`;
      await store.seedTarget(newTarget({
        id, postId: `p${n}`, workspaceId: 'ws', accountId: 'acct', caption: `Mail day ${n}: new pen pals this week`,
        postType, media, scheduledAt: T0 + atOffsetMs, ...extra,
      }));
      await engine.scheduled(id);
      return id;
    },
    script(id: string, ...faults: Fault[]) { conn.fakePlatform.scriptTarget(id, ...faults); },
    /** Advance the clock, firing due jobs and running the sweeper once a minute on the way. */
    async advance(ms: number) {
      const end = now + ms;
      while (now < end) {
        now = Math.min(end, now + 10_000);
        for (const j of jobs.filter((x) => !x.done && x.runAt <= now)) {
          j.done = true;
          await engine.runJob(j.job).catch((e) => { if (!(e as { fatal?: boolean }).fatal) throw e; });
        }
        if (now % MIN === 0) await engine.sweep().catch((e) => { if (!(e as { fatal?: boolean }).fatal) throw e; });
      }
    },
    async t(id: string) { return (await store.getTarget(id))!; },
    posts() { return conn.fakePlatform.livePosts(); },
  };
}

describe('publishing engine', () => {
  it('publishes on time, reads the post back and records the attempt', async () => {
    const w = await setup();
    const id = await w.add(5 * MIN);
    await w.advance(4 * MIN);
    expect((await w.t(id)).status).toBe('scheduled');
    await w.advance(2 * MIN);
    const t = await w.t(id);
    expect(t).toMatchObject({ status: 'published', confirmation: 'read_back', generation: 0 });
    expect(t.publishedAt! - t.scheduledAt).toBeLessThan(MIN);
    expect(w.posts()).toHaveLength(1);
    expect(w.store.attempts).toEqual([expect.objectContaining({ ok: true, idempotencyKey: idempotencyKey(id, 0) })]);
    expect(w.store.transitions.map((x) => x.to)).toEqual(['publishing', 'published']);
  });

  it('a lost response becomes outcome_unknown, then published when the post is found: one post', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'lost_response', via: 'throw' });
    await w.advance(5 * MIN + 30_000);
    expect((await w.t(id)).status).toBe('outcome_unknown');
    await w.advance(3 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'published', generation: 0 });
    expect(w.posts()).toHaveLength(1);
    expect(w.store.attempts).toHaveLength(1);
  });

  it('a lost response on a platform that cannot be searched goes to a person, never a second send', async () => {
    const w = await setup();
    Object.defineProperty(w.conn, 'canFindExisting', { value: false });
    const id = await w.add();
    w.script(id, { kind: 'lost_response', via: 'throw' });
    await w.advance(30 * MIN);
    const t = await w.t(id);
    expect(t.status).toBe('failed');
    expect(t.lastError?.action).toMatch(/If it is not, press Retry/);
    expect(w.store.attempts).toHaveLength(1);
  });

  it('a 5xx that did not post is retried only after the check window, with a new generation', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'server_error', mayHavePublished: true, stored: false });
    await w.advance(10 * MIN);
    expect((await w.t(id)).status).toBe('outcome_unknown');
    expect(w.store.attempts).toHaveLength(1);
    await w.advance(10 * MIN);
    const t = await w.t(id);
    expect(t).toMatchObject({ status: 'published', generation: 1 });
    expect(w.store.attempts.map((a) => a.idempotencyKey)).toEqual([idempotencyKey(id, 0), idempotencyKey(id, 1)]);
    expect(w.posts()).toHaveLength(1);
  });

  it('a rate limit waits at least Retry-After, then posts', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'rate_limit', retryAfterMs: 3 * MIN });
    await w.advance(6 * MIN);
    const t = await w.t(id);
    expect(t).toMatchObject({ status: 'scheduled', failures: 1 });
    expect(t.dueAt - t.firstAttemptAt!).toBeGreaterThanOrEqual(3 * MIN);
    await w.advance(5 * MIN);
    expect((await w.t(id)).status).toBe('published');
  });

  it('gives up after the retry window and alerts the owner', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, ...Array.from({ length: 40 }, () => ({ kind: 'server_error', mayHavePublished: false }) as Fault));
    await w.advance(3 * 60 * MIN);
    const t = await w.t(id);
    expect(t.status).toBe('failed');
    expect(t.lastError?.action).toBe('Press Retry to try again.');
    expect(w.sent).toEqual([expect.objectContaining({ targetId: id, severity: 'red' })]);
    expect(w.sent[0]!.message).toContain("Pine Hill Pottery");
    expect(w.posts()).toHaveLength(0);
  });

  it('an expired token holds the account: one alert counting the waiting posts, then reconnect and Retry', async () => {
    const w = await setup();
    const a = await w.add(5 * MIN);
    const b = await w.add(3 * 60 * MIN);
    w.script(a, { kind: 'token_expired' });
    await w.advance(6 * MIN);
    expect((await w.t(a)).status).toBe('failed');
    expect((await w.t(b)).status).toBe('at_risk');
    expect((await w.store.getAccount('acct'))!.status).toBe('needs_reauth');
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.message).toBe("Instagram disconnected Pine Hill Pottery's account @pinehillpottery. 2 posts are waiting.");
    expect(w.sent[0]!.action).toBe('Reconnect it, then press Retry.');

    await w.conn.refresh('acct');
    await w.engine.reconnected('acct', { kind: 'user', id: 'owner' });
    expect((await w.t(b)).status).toBe('scheduled');
    expect(w.sent[1]).toMatchObject({ targetId: a, action: 'Press Retry to post it now.' });
    expect((await w.store.listOpenAlerts()).map((x) => x.dedupeKey)).toEqual([`target:${a}`]);

    await w.engine.retry(a, { kind: 'user', id: 'owner' });
    await w.advance(4 * 60 * MIN);
    expect((await w.t(a)).status).toBe('published');
    expect((await w.t(b)).status).toBe('published');
    expect(await w.store.listOpenAlerts()).toEqual([]);
  });

  it('media out of spec is re-rendered once; a second failure alerts', async () => {
    const w = await setup();
    const ok = await w.add();
    const bad = await w.add(6 * MIN);
    w.script(ok, { kind: 'media_out_of_spec' });
    w.script(bad, { kind: 'media_out_of_spec' }, { kind: 'media_out_of_spec' });
    await w.advance(10 * MIN);
    expect(await w.t(ok)).toMatchObject({ status: 'published', rerenders: 1 });
    expect(await w.t(bad)).toMatchObject({ status: 'failed', rerenders: 1 });
    expect(w.sent.map((a) => a.targetId)).toEqual([bad]);
  });

  it('a forced disclosure blocks the post and never turns the label on', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'forced_disclosure' });
    await w.advance(10 * MIN);
    const t = await w.t(id);
    expect(t).toMatchObject({ status: 'failed', disclosure: {} });
    expect(t.lastError?.class).toBe('forced_disclosure');
    expect(w.sent).toHaveLength(1);
    expect(w.posts()).toHaveLength(0);
  });

  it('a post that gets its own id only when it finishes is recorded and read back under that id', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'processing', checks: 1 });
    await w.advance(5 * MIN + 10_000);
    const held = await w.t(id);
    expect(held.status).toBe('platform_processing');
    const reads: string[] = [];
    w.conn.getStatus = async () => ({ state: 'published', platformPostId: 'real-1', permalink: 'https://example.test/p/real-1' });
    w.conn.readBack = async (_c, pid) => { reads.push(pid); return {}; };
    await w.advance(2 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'published', platformPostId: 'real-1', permalink: 'https://example.test/p/real-1', confirmation: 'read_back' });
    expect(reads).toEqual(['real-1']);
  });

  it('async processing is polled until published', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'processing', checks: 2 });
    await w.advance(6 * MIN);
    expect((await w.t(id)).status).toBe('platform_processing');
    await w.advance(5 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'published', pollCount: 2 });
  });

  it('a platform spam hold shows amber and waits it out', async () => {
    const w = await setup();
    const id = await w.add();
    w.script(id, { kind: 'policy_hold', checks: 1 });
    await w.advance(8 * MIN);
    const held = await w.t(id);
    expect(held.status).toBe('platform_processing');
    expect(held.lastError?.class).toBe('policy_hold');
    expect(w.sent).toEqual([]);
    await w.advance(2 * 60 * MIN);
    expect((await w.t(id)).status).toBe('published');
    expect(w.posts()).toHaveLength(1);
  });

  it('two deliveries of the same job post once', async () => {
    const w = await setup();
    const id = await w.add(0);
    const job = { targetId: id, generation: 0 };
    const results = await Promise.all([w.engine.runJob(job), w.engine.runJob(job), w.engine.runJob(job)]);
    expect(results.filter((r) => r === 'done')).toHaveLength(1);
    expect(w.posts()).toHaveLength(1);
  });

  it('a job that fires early re-arms itself and does not post early', async () => {
    const w = await setup();
    const id = await w.add(10 * MIN);
    expect(await w.engine.runJob({ targetId: id, generation: 0 })).toBe('early');
    expect((await w.t(id)).status).toBe('scheduled');
    expect(w.posts()).toHaveLength(0);
  });

  it('a job for an old generation does nothing', async () => {
    const w = await setup();
    const id = await w.add(0);
    await w.advance(MIN);
    expect(await w.engine.runJob({ targetId: id, generation: 5 })).toBe('stale');
  });

  it('a crash right after posting is recovered by lease expiry and the search: one post', async () => {
    const w = await setup();
    const id = await w.add();
    w.crashNext('published');
    await w.advance(6 * MIN);
    expect((await w.t(id)).status).toBe('publishing');
    expect(w.posts()).toHaveLength(1);
    await w.advance(10 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'published', generation: 0 });
    expect(w.posts()).toHaveLength(1);
  });

  it('a crash between a failure and its alert is caught by the sweeper within a minute', async () => {
    const w = await setup();
    const id = await w.add(5 * MIN + 20_000);
    w.script(id, { kind: 'permanent' });
    w.crashNext('failed');
    await w.advance(5 * MIN + 30_000);
    expect((await w.t(id)).status).toBe('failed');
    expect(w.sent).toHaveLength(0);
    await w.advance(40_000);
    expect(w.sent).toEqual([expect.objectContaining({ targetId: id })]);
    expect((await w.t(id)).alertedAt).not.toBeNull();
  });

  it('a lost job is replaced by the sweeper before it is due', async () => {
    const w = await setup();
    const id = await w.add(10 * MIN);
    w.jobs.forEach((j) => { j.done = true; }); // the queue dropped it
    await w.advance(11 * MIN);
    expect((await w.t(id)).status).toBe('published');
  });

  it('pre-flight at T-30 moves the lowest-priority post past the quota reset and says so', async () => {
    const w = await setup({ behavior: { postLimit: { max: 2, windowMs: 24 * 60 * MIN } } });
    const first = await w.add(MIN);
    await w.advance(2 * MIN);
    expect((await w.t(first)).status).toBe('published');
    const owner = await w.add(60 * MIN, { scheduledBy: 'user' });
    const agent = await w.add(61 * MIN, { scheduledBy: 'agent' });
    await w.advance(40 * MIN);
    expect((await w.t(agent)).quotaMoves).toBe(1);
    expect((await w.t(agent)).dueAt).toBeGreaterThan((await w.t(first)).publishedAt! + 24 * 60 * MIN);
    expect((await w.t(owner)).quotaMoves).toBe(0);
    const info = (await w.store.listOpenAlerts()).filter((a) => a.severity === 'info');
    expect(info).toEqual([expect.objectContaining({ targetId: agent, code: 'engine.quota_moved' })]);
    expect(w.sent).toEqual([]); // information, not a push
  });

  it('LinkedIn gives no read access, so the proof is "accepted"', async () => {
    const w = await setup({ platform: 'linkedin' });
    const id = await w.add();
    await w.advance(6 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'published', confirmation: 'accepted_only' });
  });

  it('pre-flight holds a post the platform would refuse and alerts', async () => {
    const w = await setup({ platform: 'bluesky' });
    const id = await w.add(60 * MIN, { caption: 'x'.repeat(400) });
    const t = await w.t(id);
    expect(t.status).toBe('at_risk');
    expect(t.lastError?.code).toMatch(/^preflight\.caption/);
    expect(w.sent).toEqual([expect.objectContaining({ targetId: id })]);
  });

  it('cancel and Retry are refused in states they do not apply to', async () => {
    const w = await setup();
    const id = await w.add();
    expect(await w.engine.retry(id, { kind: 'user' })).toBe(false);
    await w.advance(6 * MIN);
    expect(await w.engine.cancel(id, { kind: 'user' })).toBe(false); // published is final
  });
});

describe('assisted accounts (The owner posts by hand)', () => {
  it('hands the post to the owner at post time, never calls the platform, and records the owner mark', async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const id = await w.add(5 * MIN);
    await w.advance(6 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'awaiting_owner', claimToken: null });
    expect(w.store.attempts).toHaveLength(0);
    expect(w.posts()).toHaveLength(0);
    expect(w.sent).toEqual([expect.objectContaining({ code: YOUR_TURN, severity: 'amber', targetId: id })]);

    await w.advance(5 * MIN); // the reminder isn't repeated while it waits
    expect(w.sent).toHaveLength(1);

    expect(await w.engine.markPosted(id, 'javascript:alert(1)', { kind: 'user' })).toBe(false);
    expect(await w.engine.markPosted(id, 'https://x.com/pinehillpottery/status/1', { kind: 'user' })).toBe(true);
    expect(await w.t(id)).toMatchObject({ status: 'published', confirmation: 'owner_marked', permalink: 'https://x.com/pinehillpottery/status/1' });
    expect(await w.store.listOpenAlerts()).toHaveLength(0);
    expect(await w.engine.markPosted(id, null, { kind: 'user' })).toBe(false); // only once
  });

  it('records a post the owner made by hand before its time, or while it needs a look, and never reminds them', async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const early = await w.add(3 * 60 * MIN);
    expect(await w.engine.markPosted(early, 'https://x.com/pinehillpottery/status/2', { kind: 'user' })).toBe(true);
    expect(await w.t(early)).toMatchObject({ status: 'published', confirmation: 'owner_marked', permalink: 'https://x.com/pinehillpottery/status/2' });

    const flagged = await w.add(60 * MIN, { caption: 'x'.repeat(281) });
    expect((await w.t(flagged)).status).toBe('at_risk');
    expect(await w.engine.markPosted(flagged, null, { kind: 'user' })).toBe(true);
    expect(await w.t(flagged)).toMatchObject({ status: 'published', confirmation: 'owner_marked', lastError: null });
    expect(await w.store.listOpenAlerts()).toHaveLength(0);

    await w.advance(4 * 60 * MIN); // their times pass: nothing more happens
    expect(w.sent.filter((a) => a.code === YOUR_TURN)).toHaveLength(0);
    expect((await w.t(early)).status).toBe('published');
  });

  it('still records the mark when the posting run hands the post over in the middle of it', async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const id = await w.add(3 * 60 * MIN);
    // The first step here (scheduled -> your turn) loses to the posting run doing the same thing.
    const update = w.store.update.bind(w.store);
    let raced = false;
    w.store.update = (async (...args: Parameters<typeof update>) => {
      if (!raced && args[2] === 'awaiting_owner') {
        raced = true;
        await update(args[0], args[1], 'awaiting_owner', { alertedAt: null }, 'the owner posts this one by hand', { kind: 'system' });
        return null;
      }
      return update(...args);
    }) as typeof update;
    expect(await w.engine.markPosted(id, null, { kind: 'user' })).toBe(true);
    expect(await w.t(id)).toMatchObject({ status: 'published', confirmation: 'owner_marked' });
  });

  it('does not remind the owner about a post they marked in the moment it was handed over', async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const id = await w.add(5 * MIN);
    // The posting run hands the post over; before it gets to the reminder, the owner marks it posted.
    const update = w.store.update.bind(w.store);
    let marked = false;
    w.store.update = (async (...args: Parameters<typeof update>) => {
      const u = await update(...args);
      if (!marked && args[2] === 'awaiting_owner' && u) {
        marked = true;
        expect(await w.engine.markPosted(id, null, { kind: 'user' })).toBe(true);
      }
      return u;
    }) as typeof update;
    await w.advance(6 * MIN);
    expect(marked).toBe(true);
    expect((await w.t(id)).status).toBe('published');
    expect(w.sent.filter((a) => a.code === YOUR_TURN)).toHaveLength(0);
    expect(await w.store.listOpenAlerts()).toHaveLength(0);
  });

  it('a post the owner chose to post themselves is handed over at its time, never sent, on an automatic account', async () => {
    const w = await setup({ platform: 'bluesky' });
    const id = await w.add(5 * MIN, { byHand: true });
    await w.advance(6 * MIN);
    expect(await w.t(id)).toMatchObject({ status: 'awaiting_owner', claimToken: null });
    expect(w.store.attempts).toHaveLength(0);
    expect(w.posts()).toHaveLength(0);
    expect(w.sent).toEqual([expect.objectContaining({ code: YOUR_TURN, targetId: id })]);
    expect(await w.engine.markPosted(id, null, { kind: 'user' })).toBe(true);
  });

  it('never records an early mark on an account Own Your Post publishes to itself', async () => {
    const w = await setup({ platform: 'bluesky' });
    const id = await w.add(3 * 60 * MIN);
    expect(await w.engine.markPosted(id, null, { kind: 'user' })).toBe(false);
    expect((await w.t(id)).status).toBe('scheduled');
  });

  it('a video on a hand-posted account is checked for its words only; the app enforces its own video rules', async () => {
    const w = await setup({ platform: 'youtube', assisted: true });
    // No title and no measured length: both would be refused for a video Own Your Post posted itself.
    const video = { assetId: 'v1', specKey: 'original', url: '', mime: 'video/mp4', width: 1080, height: 1920, bytes: 9_000_000 };
    const ok = await w.add(60 * MIN, { postType: 'reel_short', media: [video] });
    expect((await w.t(ok)).status).toBe('scheduled');
    const tooLong = await w.add(60 * MIN, { postType: 'reel_short', media: [video], caption: 'x'.repeat(6000) });
    expect((await w.t(tooLong)).status).toBe('at_risk');
  });

  it("checks the platform's limits before post time without a connection", async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const id = await w.add(60 * MIN, { caption: 'x'.repeat(281) });
    expect((await w.t(id)).status).toBe('at_risk');
  });

  it('lets the owner drop a post that is waiting for them', async () => {
    const w = await setup({ platform: 'x', assisted: true });
    const id = await w.add(5 * MIN);
    await w.advance(6 * MIN);
    expect(await w.engine.cancel(id, { kind: 'user' })).toBe(true);
    expect((await w.t(id)).status).toBe('cancelled');
    expect(await w.store.listOpenAlerts()).toHaveLength(0);
  });
});
