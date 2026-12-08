// Discrete-event chaos simulation of the publishing engine against fake platforms.
// Virtual time; every source of randomness is seeded, so a failing seed reproduces exactly.
import { createRng, FakeConnector, type Platform, type PostType, type ScenarioName } from '@sentstamp/connectors';
import { PublishEngine, type CrashPoint, type EngineConfig } from '../engine';
import type { SimStore, StoreSnapshot } from '../memory-store';
import { newTarget } from '../target';
import type { Alert, EngineAccount, PublishJob } from '../types';
import { SimQueue, type SimQueueOptions } from './sim-queue';

export interface ChaosOptions {
  seed: number;
  posts: number;
  accounts: number;
  platforms: Platform[];
  spreadHours: number;          // posts are scheduled across this many hours
  runDays: number;              // simulated time before the final check
  tightQuotaAccounts: number;   // accounts limited to 5 posts per rolling 24 h
  scenario: ScenarioName;       // fake platform fault mix
  queue: SimQueueOptions;
  crashRate: number;            // chance a process dies at each crash point
  restarts: number;             // whole-process restarts, each killing the next few steps in flight
  redeliverOnCrash: number;     // chance the queue retries a crashed run
  platformSkewMs: number;       // each platform's clock is off by up to this, either way
  sweepJitterMs: number;
  ownerDelayMs: [number, number];
  engine?: Partial<EngineConfig>;
}

export const CHAOS_DEFAULTS: ChaosOptions = {
  seed: 1,
  posts: 1000,
  accounts: 50,
  platforms: ['instagram', 'facebook_page', 'threads', 'bluesky', 'x', 'linkedin'],
  spreadHours: 72,
  runDays: 10,
  tightQuotaAccounts: 3,
  scenario: 'chaos',
  queue: { skewMs: 15_000, dropRate: 0.03, stuckRate: 0.005, dupRate: 0.05 },
  crashRate: 0.01,
  restarts: 8,
  redeliverOnCrash: 0.5,
  platformSkewMs: 5 * 60_000,
  sweepJitterMs: 5_000,
  ownerDelayMs: [10 * 60_000, 4 * 60 * 60_000],
};

export class SimCrash extends Error {
  readonly fatal = true;
  constructor(readonly at: CrashPoint | 'restart') {
    super(`simulated crash at ${at}`);
  }
}

/** Deterministic UUIDs, so the same world runs against the in-memory store and Postgres. */
export const simId = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const WORKSPACES = [
  { id: simId(1, 1), name: "Pine Hill Pottery", short: 'Pine Hill' },
  { id: simId(1, 2), name: 'Night Owl', short: 'Night Owl' },
  { id: simId(1, 3), name: 'Studio Notes', short: 'Builds' },
  { id: simId(1, 4), name: 'History Hour', short: 'Lost' },
];
const WORDS = ['mail', 'letter', 'stamp', 'draft', 'pick', 'trade', 'week', 'build', 'ship', 'story', 'crash', 'fortune', 'club', 'kid', 'route'];

export interface ChaosReport {
  opts: ChaosOptions;
  snapshot: StoreSnapshot;
  platformPosts: { platform: Platform; platformPostId: string; accountId: string; targetId: string; captionHash: string; createdAt: string }[];
  duplicates: { platform: Platform; accountId: string; captionHash: string; count: number }[];
  queue: SimQueue['stats'];
  crashes: Record<string, number>;
  unexpectedErrors: string[];
  ownerActions: Record<string, number>;
  start: number;
  end: number;
}

export async function runChaos(store: SimStore, partial: Partial<ChaosOptions> = {}, setClock?: (ms: number) => Promise<void>): Promise<ChaosReport> {
  const opts: ChaosOptions = { ...CHAOS_DEFAULTS, ...partial, queue: { ...CHAOS_DEFAULTS.queue, ...partial.queue } };
  const rng = createRng(opts.seed, 'world');
  const start = Date.UTC(2026, 10, 2, 9, 0); // Mon 2 Nov 2026, 09:00 UTC
  let now = start;
  const tick = async (ms: number) => {
    now = ms;
    if (setClock) await setClock(ms);
  };
  await tick(start);

  // ----- platforms and accounts -----
  const tight = new Set<string>();
  const accounts: EngineAccount[] = [];
  for (let i = 0; i < opts.accounts; i++) {
    const ws = WORKSPACES[i % WORKSPACES.length]!;
    const platform = opts.platforms[i % opts.platforms.length]!;
    const id = simId(2, i);
    if (i < opts.tightQuotaAccounts) tight.add(id);
    accounts.push({ id, workspaceId: ws.id, workspaceName: ws.name, platform, handle: `${ws.short.toLowerCase()}_${platform}_${i}`, status: 'active', tokenExpiresAt: null });
  }
  const connectors = new Map<Platform, FakeConnector>();
  for (const p of opts.platforms) {
    const skew = Math.round((createRng(opts.seed, 'skew', p)() * 2 - 1) * opts.platformSkewMs);
    const perAccount = Object.fromEntries([...tight].filter((a) => accounts.find((x) => x.id === a)?.platform === p).map((a) => [a, { postLimit: { max: 5, windowMs: 86_400_000 } }]));
    connectors.set(p, new FakeConnector({ platform: p, seed: `${opts.seed}:${p}`, scenario: opts.scenario, accounts: perAccount, now: () => now + skew }));
  }
  const conn = (p: Platform) => connectors.get(p)!;
  for (const a of accounts) await store.seedAccount(a);

  // ----- queue, crashes, owner -----
  const queue = new SimQueue(createRng(opts.seed, 'queue'), opts.queue);
  const crashes: Record<string, number> = {};
  const unexpectedErrors: string[] = [];
  const ownerActions: Record<string, number> = {};
  let killNext = 0;
  const reviews: { at: number; workspaceId: string }[] = [];
  const handledPermanent = new Set<string>();
  let tokenSeq = 0;

  const engine = new PublishEngine({
    store, queue,
    connector: conn,
    credentials: (a) => ({ accountId: a.id, accessToken: async () => `fake-token-${a.id}` }),
    notifier: {
      send: async (alert: Alert) => {
        const [lo, hi] = opts.ownerDelayMs;
        reviews.push({ at: now + lo + Math.floor(rng() * (hi - lo)), workspaceId: alert.workspaceId });
        return true;
      },
    },
    rng: createRng(opts.seed, 'engine'),
    newToken: () => `claim_${++tokenSeq}`,
    config: opts.engine,
    hooks: {
      crashPoint: (at) => {
        if (killNext > 0 || rng() < opts.crashRate) {
          if (killNext > 0) killNext--;
          crashes[at] = (crashes[at] ?? 0) + 1;
          throw new SimCrash(at);
        }
      },
      onError: (e, where) => unexpectedErrors.push(`${where}: ${(e as Error).stack ?? String(e)}`),
    },
  });

  // ----- posts -----
  const spreadMs = opts.spreadHours * 3_600_000;
  for (let i = 0; i < opts.posts; i++) {
    const account = accounts[i % accounts.length]!;
    const ws = WORKSPACES.find((w) => w.id === account.workspaceId)!;
    const c = conn(account.platform);
    const types = new Set(c.capabilities().postTypes.map((t) => t.type));
    let postType: PostType;
    if (!types.has('text')) postType = rng() < 0.3 && types.has('carousel') ? 'carousel' : 'feed_image';
    else postType = rng() < 0.25 && types.has('feed_image') ? 'feed_image' : 'text';
    const mediaCount = postType === 'carousel' ? 2 + Math.floor(rng() * 2) : postType === 'feed_image' ? 1 : 0;
    const media = [];
    for (let k = 0; k < mediaCount; k++) media.push(await c.prepareMedia(`asset_${i}_${k}`, postType));
    const words = Array.from({ length: 4 }, () => WORDS[Math.floor(rng() * WORDS.length)]).join(' ');
    let scheduledAt = start + 60 * 60_000 + Math.floor(rng() * spreadMs);
    if (rng() < 0.3) scheduledAt = Math.ceil(scheduledAt / 3_600_000) * 3_600_000; // the top of the hour is popular
    const timeSensitive = rng() < 0.1;
    const scheduledBy = rng() < 0.2 ? 'agent' as const : 'user' as const;
    const t = newTarget({
      id: simId(4, i), postId: simId(3, i), workspaceId: account.workspaceId, accountId: account.id,
      caption: `${ws.short} post ${i}: ${words}`, postType, media, scheduledAt, scheduledBy, timeSensitive,
    });
    const invalid = c.validate({ targetId: t.id, accountId: t.accountId, postType, caption: t.caption, overrides: {}, media, disclosure: {}, scheduledAt: new Date(scheduledAt).toISOString() })
      .filter((r) => r.severity === 'error');
    if (invalid.length) throw new Error(`fixture ${t.id} (${account.platform} ${postType}) is invalid: ${invalid.map((r) => r.code).join(', ')}`);
    await store.seedTarget(t);
    await engine.scheduled(t.id);
  }

  // ----- event loop -----
  const end = start + opts.runDays * 86_400_000;
  let nextSweep = start + 60_000;
  const restarts = Array.from({ length: opts.restarts }, () => start + Math.floor(rng() * spreadMs)).sort((a, b) => a - b);

  const run = async (fn: () => Promise<unknown>, job?: PublishJob) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof SimCrash) {
        if (job && rng() < opts.redeliverOnCrash) queue.redeliver(job, now + 10_000);
        return;
      }
      unexpectedErrors.push((e as Error).stack ?? String(e));
    }
  };

  const ownerReview = async (workspaceId: string) => {
    // The owner opens the app, reads the red banner and deals with each alert. Never turns on a disclosure label.
    for (let pass = 0; pass < 5; pass++) {
      const open = (await store.listOpenAlerts(workspaceId)).filter((a) => a.severity === 'red' && !handledPermanent.has(a.id));
      if (!open.length) return;
      for (const a of open) {
        if (a.targetId === null && a.accountId) {
          const acct = accounts.find((x) => x.id === a.accountId)!;
          await conn(acct.platform).refresh(acct.id);
          await engine.reconnected(acct.id, { kind: 'user', id: 'owner' });
          ownerActions.reconnect = (ownerActions.reconnect ?? 0) + 1;
          continue;
        }
        const t = a.targetId ? await store.getTarget(a.targetId) : null;
        if (!t || t.status !== 'failed') { handledPermanent.add(a.id); continue; }
        if (t.lastError?.class === 'forced_disclosure') {
          await engine.cancel(t.id, { kind: 'user', id: 'owner' });
          ownerActions.cancel_disclosure = (ownerActions.cancel_disclosure ?? 0) + 1;
        } else if (t.lastError?.class === 'permanent') {
          handledPermanent.add(a.id); // The owner reads it and leaves it; the alert stays open
          ownerActions.left_failed = (ownerActions.left_failed ?? 0) + 1;
        } else {
          await engine.retry(t.id, { kind: 'user', id: 'owner' });
          ownerActions.retry = (ownerActions.retry ?? 0) + 1;
        }
      }
    }
  };

  for (;;) {
    reviews.sort((a, b) => a.at - b.at);
    const next = Math.min(queue.nextFireAt(), nextSweep, reviews[0]?.at ?? Infinity, restarts[0] ?? Infinity);
    if (next > end) break;
    await tick(Math.max(now, next));

    while (restarts[0] !== undefined && restarts[0] <= now) {
      restarts.shift();
      killNext += 1 + Math.floor(rng() * 8);
      crashes.restart = (crashes.restart ?? 0) + 1;
    }
    const tasks: Promise<void>[] = [];
    for (const job of queue.takeDue(now)) tasks.push(run(() => engine.runJob(job), job));
    if (nextSweep <= now) {
      tasks.push(run(() => engine.sweep()));
      nextSweep = now + 60_000 + Math.round((rng() * 2 - 1) * opts.sweepJitterMs);
    }
    while (reviews[0] && reviews[0].at <= now) {
      const r = reviews.shift()!;
      tasks.push(run(() => ownerReview(r.workspaceId)));
    }
    await Promise.all(tasks);
  }

  // ----- collect -----
  const platformPosts: ChaosReport['platformPosts'] = [];
  const duplicates: ChaosReport['duplicates'] = [];
  for (const [p, c] of connectors) {
    for (const post of c.fakePlatform.livePosts()) {
      platformPosts.push({ platform: p, platformPostId: post.platformPostId, accountId: post.accountId, targetId: post.targetId, captionHash: post.captionHash, createdAt: post.createdAt });
    }
    for (const d of c.fakePlatform.duplicates()) duplicates.push({ platform: p, accountId: d.accountId, captionHash: d.captionHash, count: d.count });
  }
  return { opts, snapshot: await store.snapshot(), platformPosts, duplicates, queue: queue.stats, crashes, unexpectedErrors, ownerActions, start, end };
}

// ---------- verdict ----------

export interface ChaosVerdict {
  lost: string[];             // targets that ended anywhere but published, owner-cancelled or failed-and-alerted
  duplicates: number;         // extra live posts on a platform for the same target or caption
  ghosts: string[];           // live platform posts we don't show as published
  missing: string[];          // targets we show as published with no live platform post
  early: string[];            // targets claimed before their slot
  silentFailures: string[];   // failures or holds with no notified alert inside 2 minutes
  latency: { measured: number; p50: number; p99: number; max: number };
  counts: Record<string, number>;
}

const ALERT_SLA_MS = 2 * 60_000;

export function judge(r: ChaosReport): ChaosVerdict {
  const { targets, transitions, alerts } = r.snapshot;
  const byId = new Map(targets.map((t) => [t.id, t]));
  const counts: Record<string, number> = {};
  for (const t of targets) counts[t.status] = (counts[t.status] ?? 0) + 1;

  const lost: string[] = [];
  for (const t of targets) {
    if (t.status === 'published') continue;
    if (t.status === 'cancelled' && t.lastError?.class === 'forced_disclosure') continue;
    if (t.status === 'failed' && t.lastError?.class === 'permanent' &&
      alerts.some((a) => a.targetId === t.id && a.resolvedAt === null && a.notifiedAt !== null)) continue;
    lost.push(`${t.id}: ${t.status} ${t.lastError?.code ?? ''}`);
  }

  // Platform side: one live post per published target, none for anything else.
  const postsByTarget = new Map<string, number>();
  const ghosts: string[] = [];
  for (const p of r.platformPosts) {
    postsByTarget.set(p.targetId, (postsByTarget.get(p.targetId) ?? 0) + 1);
    const t = byId.get(p.targetId);
    if (!t || t.status !== 'published' || t.platformPostId !== p.platformPostId) ghosts.push(`${p.platformPostId} for ${p.targetId} (${t?.status})`);
  }
  const byCaption = r.duplicates.reduce((n, d) => n + d.count - 1, 0);
  const byTarget = [...postsByTarget.values()].reduce((n, c) => n + Math.max(0, c - 1), 0);
  const duplicates = Math.max(byCaption, byTarget);
  const live = new Set(r.platformPosts.map((p) => p.platformPostId));
  const missing = targets.filter((t) => t.status === 'published' && (!t.platformPostId || !live.has(t.platformPostId))).map((t) => t.id);

  // Never before the slot.
  const early = transitions.filter((x) => x.to === 'publishing' && x.at < byId.get(x.targetId)!.scheduledAt).map((x) => x.targetId);

  // Every failure or hold has a notified alert within the SLA, for the post or for its account.
  const silentFailures: string[] = [];
  for (const x of transitions) {
    if (x.to !== 'failed' && x.to !== 'at_risk') continue;
    const t = byId.get(x.targetId)!;
    const ok = alerts.some((a) =>
      (a.targetId === t.id || (a.targetId === null && a.accountId === t.accountId)) &&
      a.severity === 'red' && a.createdAt <= x.at + ALERT_SLA_MS && (a.resolvedAt === null || a.resolvedAt >= x.at) &&
      a.notifiedAt !== null && a.notifiedAt <= Math.max(x.at, a.createdAt) + ALERT_SLA_MS);
    if (!ok) silentFailures.push(`${t.id} -> ${x.to} at ${new Date(x.at).toISOString()}`);
  }

  // Scheduled-to-start delay for posts that were never held or moved before their first attempt.
  const firstClaim = new Map<string, number>();
  const heldBefore = new Set<string>();
  for (const x of transitions) {
    if (x.to === 'at_risk' && !firstClaim.has(x.targetId)) heldBefore.add(x.targetId);
    if (x.to === 'publishing' && !firstClaim.has(x.targetId)) firstClaim.set(x.targetId, x.at);
  }
  const delays = targets
    .filter((t) => t.quotaMoves === 0 && !heldBefore.has(t.id) && firstClaim.has(t.id))
    .map((t) => firstClaim.get(t.id)! - t.scheduledAt)
    .sort((a, b) => a - b);
  const pct = (q: number) => delays[Math.min(delays.length - 1, Math.ceil(q * delays.length) - 1)] ?? 0;

  return {
    lost, duplicates, ghosts, missing, early, silentFailures,
    latency: { measured: delays.length, p50: pct(0.5), p99: pct(0.99), max: delays[delays.length - 1] ?? 0 },
    counts,
  };
}
