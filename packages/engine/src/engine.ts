// The publishing engine. Spec: docs/spec/connectors.md.
// Rules it keeps:
// - the database is the source of truth and its clock decides when something is due;
// - every status change is a compare-and-set through EngineStore.update or claim, so duplicate jobs are harmless;
// - after anything that may have posted, we look for the post before trying again (outcome_unknown);
// - the attempt generation bumps only once we have shown the previous attempt did not post;
// - every failure ends in an alert, and the sweeper re-raises any alert a crash skipped.
import {
  captionHash, getCapabilities, idempotencyKey, PLATFORM_LABELS, resolveParts, resolveTags, threadParts, validateTarget, type AccountCredentials, type Connector, type PlatformCapabilities, type PlatformError,
  type Platform, type PublishResult, type TargetInput,
} from '@sentstamp/connectors';
import { accountAlert, movedAlert, targetAlert, YOUR_TURN, yourTurnAlert } from './alerts';
import { bucketRules, planQuotaMoves, type BucketRule } from './limiter';
import { backoffMs, DEFAULT_RETRY, retryDeadline, type RetryPolicy } from './retry';
import {
  SYSTEM, type Actor, type AlertInput, type EngineAccount, type EngineStore, type EngineTarget, type Expect,
  type JobQueue, type Notifier, type PublishJob, type SentWords, type TargetError, type TargetPatch, type ThreadPart,
} from './types';

export interface EngineConfig {
  leaseMs: number;             // a claimed target with no result after this is treated as outcome_unknown
  lookaheadMs: number;         // the sweeper checks jobs for targets due this soon
  graceMs: number;             // a target this overdue gets a fresh job even if one looks live
  maxEarlyCompensationMs: number;
  firstCheckMs: number;        // first look for a possibly-posted post
  recheckMs: number;
  checkWindowMs: number;       // how long we keep looking before calling it "not posted"
  findPaddingMs: number;       // widen the search window for platform clock skew
  preflightLeadMs: number;     // second pre-flight this long before the slot
  processingPollMs: number;
  processingPollCapMs: number;
  policyHoldPollMs: number;
  atRiskHorizonMs: number;     // when an account breaks, posts due this soon go at_risk
  retry: RetryPolicy;
  limits: (caps: PlatformCapabilities, accountId: string) => BucketRule[];
}

export const DEFAULT_CONFIG: EngineConfig = {
  leaseMs: 5 * 60_000,
  lookaheadMs: 2 * 60_000,
  graceMs: 20_000,
  maxEarlyCompensationMs: 5 * 60_000,
  firstCheckMs: 60_000,
  recheckMs: 2 * 60_000,
  checkWindowMs: 10 * 60_000,
  findPaddingMs: 15 * 60_000,
  preflightLeadMs: 30 * 60_000,
  processingPollMs: 30_000,
  processingPollCapMs: 10 * 60_000,
  policyHoldPollMs: 60 * 60_000,
  atRiskHorizonMs: 24 * 60 * 60_000,
  retry: DEFAULT_RETRY,
  limits: bucketRules,
};

export type CrashPoint = 'claimed' | 'published' | 'recorded' | 'failed' | 'alerting' | 'sweep';

export interface EngineHooks {
  /** Simulation only: may throw an error with `fatal: true` to model the process dying here. */
  crashPoint?(at: CrashPoint): void;
  onError?(e: unknown, where: string): void;
}

export interface EngineDeps {
  store: EngineStore;
  queue: JobQueue;
  connector: (platform: Platform) => Connector;
  credentials: (account: EngineAccount) => AccountCredentials;
  notifier: Notifier;
  rng: () => number;
  newToken: () => string;
  config?: Partial<EngineConfig>;
  hooks?: EngineHooks;
}

export type RunOutcome = 'stale' | 'early' | 'at_risk' | 'throttled' | 'lost_race' | 'done';

export const isFatal = (e: unknown) => typeof e === 'object' && e !== null && (e as { fatal?: unknown }).fatal === true;

const ACCOUNT_DOWN = (p: string): TargetError => ({
  class: 'user_fixable', code: 'engine.account_needs_reconnect', message: `${p} disconnected this account.`,
  action: 'Reconnect it, then press Retry.', affectsAccount: true,
});

const RELEASE: TargetPatch = { leaseUntil: null, claimToken: null };

/** The words recorded for this attempt (overrides.sentWords), if they belong to it. */
function sentWordsOf(overrides: Record<string, unknown>, generation: number): SentWords | null {
  const w = overrides.sentWords as SentWords | undefined;
  return w && typeof w === 'object' && w.generation === generation && typeof w.caption === 'string' ? w : null;
}

const hasTags = (t: EngineTarget) => t.caption.includes('@[') || (threadParts(t.overrides) ?? []).some((p) => p.includes('@['));

/**
 * A thread's parts as they go out on this account: tagged people (@[Name]) become its platform's handles. Within an
 * attempt that already recorded its words, those words, so a resumed thread or a search matches what went out.
 */
function partsFor(t: EngineTarget, account: EngineAccount): string[] | null {
  const parts = threadParts(t.overrides);
  if (!parts) return null;
  const sent = sentWordsOf(t.overrides, t.generation)?.parts;
  return sent && sent.length === parts.length ? sent : resolveParts(parts, account.platform, account.tags);
}

/** The parts of a thread already out, from overrides.threadPosted. */
export function postedParts(o: Record<string, unknown>): ThreadPart[] {
  const p = o.threadPosted;
  return Array.isArray(p) ? p.filter((x): x is ThreadPart => !!x && typeof (x as ThreadPart).id === 'string' && !!(x as ThreadPart).id) : [];
}

/** A later part of a thread failed: say exactly which parts went out, and that Retry sends only the rest. */
function partFailed(e: PlatformError, i: number, n: number): PlatformError {
  const out = i === 1 ? `Part 1 of ${n} went out` : `Parts 1 to ${i} of ${n} went out`;
  return {
    ...e,
    ownerMessage: `${out}; part ${i + 1} did not. ${e.ownerMessage}`,
    ownerAction: `${e.ownerAction} Only the parts that did not go out are sent again.`.trim(),
  };
}

export class PublishEngine {
  readonly cfg: EngineConfig;
  private readonly store: EngineStore;

  constructor(private readonly d: EngineDeps) {
    this.cfg = { ...DEFAULT_CONFIG, ...d.config };
    this.store = d.store;
  }

  // ---------- entry points ----------

  /** Call after a target enters `scheduled`: first pre-flight, then its job. */
  async scheduled(targetId: string): Promise<void> {
    await this.preflight(targetId, 'schedule');
    const t = await this.store.getTarget(targetId);
    if (t?.status === 'scheduled') await this.enqueue(t);
  }

  /** The delayed job body. Safe to run twice, late, early or for an old generation. */
  async runJob(job: PublishJob): Promise<RunOutcome> {
    const s = this.store;
    const t = await s.getTarget(job.targetId);
    if (!t || t.status !== 'scheduled' || t.generation !== job.generation) return 'stale';
    const now = await s.now();
    if (t.dueAt > now) {
      // Fired early: the queue's clock runs ahead of ours, or the slot moved. Re-arm for the real time.
      const skew = t.jobDueAt === t.dueAt ? Math.min(t.dueAt - now, this.cfg.maxEarlyCompensationMs) : 0;
      await this.enqueue(t, t.dueAt + skew);
      return 'early';
    }
    const account = await s.getAccount(t.accountId);
    if (!account) return 'stale';
    if (account.status !== 'active') {
      await this.holdForAccount(t, account);
      return 'at_risk';
    }
    if (account.publishMode === 'assisted' || t.byHand) return this.handToOwner(t, account);
    const conn = this.d.connector(account.platform);
    const take = await s.takeTokens(this.cfg.limits(conn.capabilities(), account.id));
    if (!take.ok) {
      const u = await s.update(t.id, { status: 'scheduled', generation: t.generation }, null, { dueAt: now + take.waitMs }, 'rate limit', SYSTEM);
      if (u) await this.enqueue(u);
      return 'throttled';
    }
    const token = this.d.newToken();
    const c = await s.claim(t.id, t.generation, token, this.cfg.leaseMs);
    if (!c) return 'lost_race';
    this.crash('claimed');

    const key = idempotencyKey(c.id, c.generation);
    const started = c.attemptStartedAt ?? now;
    const parts = partsFor(c, account);
    // Words with tagged people depend on the People list, which can change while the answer is lost: record what
    // this attempt sends, so the search after a lost answer looks for exactly that. No record, no send.
    if (hasTags(c)) {
      const sent: SentWords = { generation: c.generation, caption: resolveTags(c.caption, account.platform, account.tags), ...(parts ? { parts } : {}) };
      const saved = sentWordsOf(c.overrides, c.generation);
      const words = saved ?? sent;
      if (!saved && !(await s.saveSentWords(c.id, c.generation, sent))) return 'lost_race';
      c.overrides = { ...c.overrides, sentWords: words };
    }
    const result = parts ? await this.publishThread(conn, account, c, parts, key) : await this.publishOnce(conn, account, this.input(c, account), key);
    this.crash('published');
    await s.recordAttempt({
      targetId: c.id, generation: c.generation, idempotencyKey: key, startedAt: started, durationMs: (await s.now()) - started,
      ok: result.ok, platformPostId: result.ok ? result.platformPostId : null,
      errorCode: result.ok ? null : result.error.code, errorClass: result.ok ? null : result.error.class,
    });
    this.crash('recorded');
    await this.afterPublish(c, account, conn, result, { status: 'publishing', claimToken: token });
    return 'done';
  }

  private async publishOnce(conn: Connector, account: EngineAccount, input: TargetInput, key: string): Promise<PublishResult> {
    try {
      return await conn.publish(this.d.credentials(account), input, key);
    } catch (thrown) {
      if (isFatal(thrown)) throw thrown;
      return { ok: false, error: conn.classifyError({ thrown }) };
    }
  }

  /**
   * A thread: each part goes out as a reply to the part before, in order. Parts already out (recorded in
   * overrides.threadPosted by an earlier try) are never sent again. Photos go on the first part only.
   * The result stands for the whole thread: its id and link are the first part's.
   */
  private async publishThread(conn: Connector, account: EngineAccount, c: EngineTarget, parts: string[], key: string): Promise<PublishResult> {
    const done = postedParts(c.overrides);
    const base = this.input(c, account);
    const first = done.length;
    for (let i = first; i < parts.length; i++) {
      // Every part is a post to the platform: each one after the first of this try takes its own rate-limit token.
      if (i > first) {
        const take = await this.store.takeTokens(this.cfg.limits(conn.capabilities(), account.id));
        if (!take.ok) {
          return { ok: false, error: partFailed({
            class: 'retryable', code: 'engine.thread_rate_limit', retryAfterMs: take.waitMs, mayHavePublished: false,
            ownerMessage: `${labelOf(account)} allows only so many posts at a time.`, ownerAction: 'The rest goes out by itself shortly.',
          }, i, parts.length) };
        }
      }
      const input: TargetInput = i === 0 ? { ...base, caption: parts[0]! } : {
        ...base, caption: parts[i]!, postType: 'text', media: [],
        overrides: { ...base.overrides, altText: [], replyTo: { id: done[i - 1]!.id, rootId: done[0]!.id } },
      };
      const r = await this.publishOnce(conn, account, input, i === 0 ? key : `${key}:${i}`);
      if (!r.ok) return i === 0 ? r : { ok: false, error: partFailed(r.error, i, parts.length) };
      done.push({ id: r.platformPostId, ...(r.permalink ? { permalink: r.permalink } : {}) });
      // Another attempt took over (or the post moved on): stop, so two workers never send the same parts.
      if (!(await this.store.saveThreadProgress(c.id, c.generation, done))) {
        return { ok: false, error: { class: 'retryable', code: 'engine.thread_taken_over', ownerMessage: 'Another try took over this thread.', ownerAction: '', mayHavePublished: false } };
      }
    }
    return { ok: true, platformPostId: done[0]!.id, ...(done[0]!.permalink ? { permalink: done[0]!.permalink } : {}), state: 'published' };
  }

  /** Runs every minute. Each part is idempotent; two sweepers at once are harmless. */
  async sweep(): Promise<void> {
    const s = this.store;
    const now = await s.now();

    for (const t of await s.listTargets({ statuses: ['scheduled'], dueBefore: now + this.cfg.preflightLeadMs })) {
      if (t.preflightAt === null) await this.safe(() => this.preflight(t.id, 't30'), 'preflight');
    }

    for (const t of await s.listTargets({ statuses: ['scheduled'], dueBefore: now + this.cfg.lookaheadMs })) {
      await this.safe(async () => {
        const needsJob = t.jobRunId === null || t.jobDueAt !== t.dueAt || t.dueAt < now - this.cfg.graceMs || !(await this.d.queue.isLive(t.jobRunId));
        if (needsJob) await this.enqueue(t);
      }, 'enqueue');
      this.crash('sweep');
    }

    for (const t of await s.listTargets({ statuses: ['publishing'], leaseExpiredBefore: now })) {
      await this.safe(() => this.recoverLease(t), 'lease');
    }

    for (const t of await s.listTargets({ statuses: ['outcome_unknown', 'platform_processing'], checkDueBefore: now })) {
      await this.safe(() => (t.status === 'outcome_unknown' ? this.checkUnknown(t) : this.pollProcessing(t)), 'check');
      this.crash('sweep');
    }

    // Posts held for a broken account whose account is healthy again (a reconnect that stopped halfway).
    const health = new Map<string, boolean>();
    for (const t of await s.listTargets({ statuses: ['at_risk'] })) {
      if (!t.lastError?.affectsAccount) continue;
      if (!health.has(t.accountId)) health.set(t.accountId, (await s.getAccount(t.accountId))?.status === 'active');
      if (health.get(t.accountId)) await this.safe(() => this.release(t, SYSTEM), 'release');
    }

    // A crash between a failure and its alert must not leave a silent failure.
    for (const t of await s.listTargets({ statuses: ['failed', 'at_risk'], unalerted: true })) {
      await this.safe(() => this.raiseFor(t), 'alert');
    }
    // Same for "your turn" reminders on assisted accounts.
    for (const t of await s.listTargets({ statuses: ['awaiting_owner'], unalerted: true })) {
      await this.safe(() => this.remindOwner(t), 'remind');
    }
    for (const a of await s.listOpenAlerts()) {
      if ((a.severity === 'red' || a.code === YOUR_TURN) && a.notifiedAt === null) await this.safe(() => this.notify(a.id, a), 'notify');
    }
  }

  // ---------- owner actions ----------

  async retry(targetId: string, actor: Actor): Promise<boolean> {
    const s = this.store;
    const t = await s.getTarget(targetId);
    if (!t || t.status !== 'failed') return false;
    const now = await s.now();
    const u = await s.update(t.id, { status: 'failed', generation: t.generation }, 'scheduled', {
      generation: t.generation + 1, dueAt: now, failures: 0, rerenders: 0, firstAttemptAt: null, retryDeadline: null,
      attemptStartedAt: null, lastError: null, alertedAt: null, preflightAt: null, nextCheckAt: null, checkDeadline: null,
    }, 'owner pressed Retry', actor);
    if (!u) return false;
    await s.resolveAlerts({ targetId: t.id });
    await this.enqueue(u);
    return true;
  }

  /**
   * The owner reconnected the account: held posts go back to scheduled. Posts that already failed keep
   * waiting for Retry, each with its own alert so the account alert can close.
   */
  async reconnected(accountId: string, actor: Actor): Promise<void> {
    const s = this.store;
    await s.setAccountStatus(accountId, 'active', actor);
    const account = await s.getAccount(accountId);
    // Release posts before closing the alert: if this stops halfway, the alert stays open and the sweeper finishes the job.
    for (const t of await s.listTargets({ accountId, statuses: ['at_risk'] })) {
      if (t.lastError?.affectsAccount) await this.release(t, actor);
    }
    for (const t of await s.listTargets({ accountId, statuses: ['failed'] })) {
      if (!t.lastError?.affectsAccount) continue;
      if (account) {
        const err: TargetError = {
          ...t.lastError, affectsAccount: false,
          message: `@${account.handle} is reconnected, but this post failed while it was disconnected.`, action: 'Press Retry to post it now.',
        };
        const u = await s.update(t.id, { status: 'failed', generation: t.generation }, null, { lastError: err, alertedAt: null }, 'account reconnected', actor);
        if (u) await this.raiseFor(u, account);
      }
    }
    await s.resolveAlerts({ dedupeKey: `account:${accountId}` });
  }

  /** at_risk -> scheduled once whatever held it is fixed. */
  private async release(t: EngineTarget, actor: Actor): Promise<void> {
    const now = await this.store.now();
    const u = await this.store.update(t.id, { status: 'at_risk', generation: t.generation }, 'scheduled',
      { dueAt: Math.max(t.dueAt, now), lastError: null, alertedAt: null }, 'account reconnected', actor);
    if (u) await this.enqueue(u);
  }

  /** Retry every post that failed because the account broke. */
  async retryAccount(accountId: string, actor: Actor): Promise<number> {
    let n = 0;
    for (const t of await this.store.listTargets({ accountId, statuses: ['failed'] })) {
      if (t.lastError?.affectsAccount && (await this.retry(t.id, actor))) n++;
    }
    return n;
  }

  /**
   * The owner posted an assisted target by hand. A permalink, if given, is stored as given; we never read it
   * back, so the target is marked owner_marked rather than confirmed.
   */
  async markPosted(targetId: string, permalink: string | null, actor: Actor): Promise<boolean> {
    const s = this.store;
    if (permalink !== null && !/^https:\/\/\S+$/.test(permalink)) return false;
    // A post made by hand before Own Your Post asked (scheduled), or while it "needs a look" (at_risk), is
    // walked to "your turn" and then to posted, so its history reads like any other hand-posted post.
    // Each step re-reads the row: if the posting run hands the same post to its owner in between, the
    // step here loses that race, sees "your turn" on the next pass and still records the mark. Only on an
    // account the owner posts to by hand; one Own Your Post publishes to itself must never be recorded this way.
    for (let step = 0; step < 4; step++) {
      const t = await s.getTarget(targetId);
      if (!t) return false;
      const expect: Expect = { status: t.status, generation: t.generation };
      if (t.status === 'awaiting_owner') {
        const u = await s.update(t.id, expect, 'published',
          { permalink, confirmation: 'owner_marked', publishedAt: await s.now(), lastError: null }, 'owner marked it posted', actor);
        if (!u) continue;
        await s.resolveAlerts({ targetId: t.id });
        return true;
      }
      if (t.status !== 'scheduled' && t.status !== 'at_risk') return false;
      const account = await s.getAccount(t.accountId);
      if (account?.publishMode !== 'assisted' && !t.byHand) return false;
      if (t.status === 'at_risk') {
        await s.update(t.id, expect, 'scheduled', { lastError: null, alertedAt: null }, 'the owner posted it by hand', actor);
      } else {
        await s.update(t.id, expect, 'awaiting_owner', { ...RELEASE, alertedAt: await s.now() }, 'the owner posted it before its time', actor);
      }
    }
    return false;
  }

  async cancel(targetId: string, actor: Actor): Promise<boolean> {
    const s = this.store;
    const t = await s.getTarget(targetId);
    if (!t) return false;
    const u = await s.update(t.id, { status: t.status, generation: t.generation }, 'cancelled', { ...RELEASE }, 'cancelled', actor).catch(() => null);
    if (!u) return false;
    await s.resolveAlerts({ targetId: t.id });
    return true;
  }

  // ---------- pre-flight ----------

  async preflight(targetId: string, stage: 'schedule' | 't30'): Promise<TargetError[]> {
    const s = this.store;
    const t = await s.getTarget(targetId);
    if (!t || (t.status !== 'scheduled' && t.status !== 'at_risk')) return [];
    const account = await s.getAccount(t.accountId);
    if (!account) return [];
    // Assisted accounts have no connector or login: only the platform's published limits are checked.
    const conn = account.publishMode === 'assisted' || t.byHand ? null : this.d.connector(account.platform);
    const now = await s.now();
    const expect: Expect = { status: t.status, generation: t.generation };

    if (account.status !== 'active') {
      if (t.status === 'scheduled') await this.holdForAccount(t, account);
      return [ACCOUNT_DOWN(labelOf(account))];
    }

    const problems: TargetError[] = [];
    let patch: TargetPatch = stage === 't30' ? { preflightAt: now } : {};
    const results = conn ? conn.validate(this.input(t, account)) : validateTarget(getCapabilities(account.platform), this.input(t, account));
    // A video on a hand-posted account is the person's to add in the app, which enforces its own video
    // rules; Own Your Post checks only the words it hands over.
    const handVideo = !conn && t.media.some((m) => m.mime.startsWith('video/'));
    const errors = results.filter((r) => r.severity === 'error' && (!handVideo || r.code.startsWith('caption.')));
    if (conn && errors.length && errors.every((r) => r.autoFix === 'rerender') && t.rerenders < 1) {
      const media = await Promise.all(t.media.map((m) => conn.prepareMedia(m.assetId, m.specKey)));
      patch = { ...patch, media, rerenders: t.rerenders + 1 };
    } else if (errors[0]) {
      problems.push({ class: 'user_fixable', code: `preflight.${errors[0].code}`, message: errors[0].message, action: 'Edit the post to fix it.', affectsAccount: false });
    }

    if (problems[0]) {
      if (t.status === 'scheduled') {
        const u = await s.update(t.id, expect, 'at_risk', { ...patch, lastError: problems[0], alertedAt: null }, `pre-flight: ${problems[0].code}`, SYSTEM);
        if (u) await this.raiseFor(u, account);
      }
      return problems;
    }

    if (t.status === 'at_risk') {
      const u = await s.update(t.id, expect, 'scheduled', { ...patch, dueAt: Math.max(t.dueAt, now), lastError: null, alertedAt: null }, 'pre-flight passed', SYSTEM);
      if (u) {
        await s.resolveAlerts({ targetId: t.id });
        await this.enqueue(u);
      }
    } else if (Object.keys(patch).length) {
      await s.update(t.id, expect, null, patch, 'pre-flight passed', SYSTEM);
    }
    if (stage === 't30' && conn) await this.planQuota(t, account, conn);
    return [];
  }

  /** Move the lowest-priority posts past the quota reset instead of letting them fail at publish time. */
  private async planQuota(t: EngineTarget, account: EngineAccount, conn: Connector): Promise<void> {
    const s = this.store;
    const q = (await conn.readQuota(this.d.credentials(account))).find((b) => b.limit !== null && b.resetsAt);
    if (!q || q.limit === null || !q.resetsAt) return;
    const resetsAt = Date.parse(q.resetsAt);
    const inFlight = (await s.listTargets({ accountId: account.id, statuses: ['publishing'] })).length;
    // Posts the owner chose to post themselves use none of the platform's allowance.
    const cands = (await s.listTargets({ accountId: account.id, statuses: ['scheduled'], dueBefore: resetsAt })).filter((c) => !c.byHand);
    if (!cands.some((c) => c.id === t.id)) return;
    const moves = planQuotaMoves(cands, q.limit - q.used - inFlight, resetsAt);
    for (const m of moves) {
      const c = cands.find((x) => x.id === m.id);
      if (!c) continue;
      const u = await s.update(c.id, { status: 'scheduled', generation: c.generation }, null,
        { dueAt: m.newDueAt, preflightAt: null, quotaMoves: c.quotaMoves + 1 }, 'quota planner moved it', SYSTEM);
      if (u) await this.info(movedAlert(account, u, m.newDueAt));
    }
  }

  // ---------- outcomes ----------

  private async afterPublish(t: EngineTarget, account: EngineAccount, conn: Connector, result: PublishResult, expect: Expect): Promise<void> {
    if (result.ok) {
      if (result.state === 'processing') return this.toProcessing(t, expect, result.platformPostId, result.permalink ?? null);
      return this.confirm(t, account, conn, expect, result.platformPostId, result.permalink ?? null);
    }
    return this.onError(t, account, conn, expect, result.error);
  }

  private async confirm(t: EngineTarget, account: EngineAccount, conn: Connector, expect: Expect, platformPostId: string, permalink: string | null): Promise<void> {
    const s = this.store;
    let confirmation: 'read_back' | 'accepted_only' = 'accepted_only';
    if (conn.capabilities().canReadBackPost) {
      const rb = await conn.readBack(this.d.credentials(account), platformPostId);
      if (!rb) return this.toProcessing(t, expect, platformPostId, permalink);   // accepted but not visible yet
      permalink = rb.permalink ?? permalink;
      confirmation = 'read_back';
    }
    const now = await s.now();
    const u = await s.update(t.id, expect, 'published', {
      ...RELEASE, platformPostId, permalink, confirmation, publishedAt: now, lastError: null, nextCheckAt: null, checkDeadline: null,
    }, confirmation === 'read_back' ? 'published and read back' : 'published; platform gives no read access', SYSTEM);
    if (u) await s.resolveAlerts({ targetId: t.id });
  }

  private async toProcessing(t: EngineTarget, expect: Expect, platformPostId: string, permalink: string | null): Promise<void> {
    const now = await this.store.now();
    const pollCount = expect.status === 'platform_processing' ? t.pollCount + 1 : 0;
    const wait = Math.min(this.cfg.processingPollCapMs, this.cfg.processingPollMs * 2 ** pollCount);
    await this.store.update(t.id, expect, 'platform_processing', {
      ...RELEASE, platformPostId, permalink, pollCount, nextCheckAt: now + wait, checkDeadline: null,
    }, 'platform is processing it', SYSTEM);
  }

  private async onError(t: EngineTarget, account: EngineAccount, conn: Connector, expect: Expect, raw: PlatformError): Promise<void> {
    const s = this.store;
    const now = await s.now();
    const err = toError(raw);
    if (raw.mayHavePublished && conn.canFindExisting === false) {
      return this.fail(t, account, expect, cannotCheck(err, labelOf(account)), `may have posted: ${err.code}; ${labelOf(account)} cannot be searched`);
    }
    if (raw.mayHavePublished) {
      await s.update(t.id, expect, 'outcome_unknown', {
        ...RELEASE, lastError: err, platformPostId: null, nextCheckAt: now + this.cfg.firstCheckMs, checkDeadline: now + this.cfg.checkWindowMs,
      }, `may have posted: ${err.code}`, SYSTEM);
      return;
    }
    // A post the platform itself failed while processing will never appear, so a new generation is safe.
    const regen: TargetPatch = expect.status === 'platform_processing'
      ? { generation: t.generation + 1, platformPostId: null, permalink: null, pollCount: 0, nextCheckAt: null } : {};
    const reschedule = async (patch: TargetPatch, reason: string) => {
      const u = await s.update(t.id, expect, 'scheduled', { ...RELEASE, ...regen, lastError: err, ...patch }, reason, SYSTEM);
      if (u) await this.enqueue(u);
      return u;
    };

    switch (err.class) {
      case 'retryable': {
        if (err.code.endsWith('.quota_exceeded')) {
          const due = now + (raw.retryAfterMs ?? 60 * 60_000) + 60_000;
          const u = await reschedule({ dueAt: due, failures: 0, firstAttemptAt: null, retryDeadline: null, preflightAt: null, quotaMoves: t.quotaMoves + 1 }, 'quota used up; moved past the reset');
          if (u) await this.info(movedAlert(account, u, due));
          return;
        }
        const deadline = t.retryDeadline ?? retryDeadline(t.firstAttemptAt ?? now, t.scheduledAt, t.timeSensitive, this.cfg.retry);
        const next = now + backoffMs(t.failures, this.d.rng, this.cfg.retry, raw.retryAfterMs);
        if (next > deadline) {
          return this.fail(t, account, expect, { ...err, message: `${err.message} We kept trying until ${new Date(deadline).toISOString().slice(11, 16)} UTC and stopped.`, action: 'Press Retry to try again.' }, 'retry window used up');
        }
        await reschedule({ dueAt: next, failures: t.failures + 1, retryDeadline: deadline }, `retry after ${err.code}`);
        return;
      }
      case 'system_fixable': {
        if (t.rerenders >= 1) return this.fail(t, account, expect, err, 'media failed again after re-render');
        const media = await Promise.all(t.media.map((m) => conn.prepareMedia(m.assetId, m.specKey)));
        await reschedule({ media, rerenders: t.rerenders + 1, dueAt: now }, 're-rendered media');
        return;
      }
      case 'policy_hold':
        await reschedule({ dueAt: now + this.cfg.policyHoldPollMs }, 'platform hold; waiting');
        return;
      default:
        return this.fail(t, account, expect, err, err.code);
    }
  }

  private async fail(t: EngineTarget, account: EngineAccount, expect: Expect, err: TargetError, reason: string): Promise<void> {
    const s = this.store;
    const u = await s.update(t.id, expect, 'failed', { ...RELEASE, lastError: err, nextCheckAt: null, checkDeadline: null, alertedAt: null }, reason, SYSTEM);
    if (!u) return;
    this.crash('failed');
    await this.raiseFor(u, account);
  }

  /** The account itself is broken: mark it, and hold its posts due in the next day. */
  private async breakAccount(account: EngineAccount, err: TargetError): Promise<void> {
    const s = this.store;
    await s.setAccountStatus(account.id, 'needs_reauth', SYSTEM);
    const now = await s.now();
    for (const o of await s.listTargets({ accountId: account.id, statuses: ['scheduled'], dueBefore: now + this.cfg.atRiskHorizonMs })) {
      await s.update(o.id, { status: 'scheduled', generation: o.generation }, 'at_risk', { lastError: err, alertedAt: null }, 'account needs reconnecting', SYSTEM);
    }
  }

  /** Hold a due post because its account is broken, and refresh the account's alert. */
  private async holdForAccount(t: EngineTarget, account: EngineAccount): Promise<void> {
    const err = ACCOUNT_DOWN(labelOf(account));
    const u = await this.store.update(t.id, { status: 'scheduled', generation: t.generation }, 'at_risk', { lastError: err, alertedAt: null }, 'account needs reconnecting', SYSTEM);
    if (u) await this.raiseFor(u, account);
  }

  // ---------- checks after uncertain or async publishes ----------

  private async checkUnknown(t: EngineTarget): Promise<void> {
    const s = this.store;
    const account = await s.getAccount(t.accountId);
    if (!account) return;
    const conn = this.d.connector(account.platform);
    const now = await s.now();
    const expect: Expect = { status: 'outcome_unknown', generation: t.generation };
    if (conn.canFindExisting === false) {
      const err: TargetError = t.lastError ?? { class: 'retryable', code: 'engine.worker_lost', message: 'The post may have gone out.', action: '', affectsAccount: false };
      return this.fail(t, account, expect, cannotCheck(err, labelOf(account)), `${labelOf(account)} cannot be searched; a person checks`);
    }
    const from = (t.attemptStartedAt ?? t.dueAt) - this.cfg.findPaddingMs;
    // In a thread, look for the part that was going out when the answer was lost.
    const parts = partsFor(t, account);
    const done = postedParts(t.overrides);
    const looking = parts ? parts[Math.min(done.length, parts.length - 1)]! : sentWordsOf(t.overrides, t.generation)?.caption ?? resolveTags(t.caption, account.platform, account.tags);
    const hit = await conn.findExisting(this.d.credentials(account), {
      captionHash: captionHash(looking), windowStart: new Date(from).toISOString(), windowEnd: new Date(now + this.cfg.findPaddingMs).toISOString(),
    });
    // A part already recorded is not the one being looked for (two parts can have the same words).
    const found = hit && !done.some((p) => p.id === hit.platformPostId) ? hit : null;
    if (found && parts && done.length + 1 < parts.length) {
      // That part is out: record it, and send only the parts after it on a fresh attempt.
      const posted = [...done, { id: found.platformPostId, ...(found.permalink ? { permalink: found.permalink } : {}) }];
      if (!(await s.saveThreadProgress(t.id, t.generation, posted))) return;
      const u = await s.update(t.id, expect, 'scheduled', { generation: t.generation + 1, dueAt: now, nextCheckAt: null, checkDeadline: null },
        `part ${posted.length} of the thread found; sending the rest`, SYSTEM);
      if (u) await this.enqueue(u);
      return;
    }
    const first = parts ? done[0] : undefined;
    if (found) return this.confirm(t, account, conn, expect, first?.id ?? found.platformPostId, first ? first.permalink ?? null : found.permalink ?? null);
    if (t.checkDeadline !== null && now < t.checkDeadline) {
      await s.update(t.id, expect, null, { nextCheckAt: now + this.cfg.recheckMs }, 'not found yet', SYSTEM);
      return;
    }
    const u = await s.update(t.id, expect, 'scheduled', {
      generation: t.generation + 1, dueAt: now, nextCheckAt: null, checkDeadline: null, failures: t.failures + 1,
    }, 'not posted; trying again with a new generation', SYSTEM);
    if (u) await this.enqueue(u);
  }

  private async pollProcessing(t: EngineTarget): Promise<void> {
    const s = this.store;
    const account = await s.getAccount(t.accountId);
    if (!account) return;
    const conn = this.d.connector(account.platform);
    const now = await s.now();
    const expect: Expect = { status: 'platform_processing', generation: t.generation };
    const toUnknown = () => s.update(t.id, expect, 'outcome_unknown', {
      platformPostId: null, permalink: null, nextCheckAt: now + this.cfg.firstCheckMs, checkDeadline: now + this.cfg.checkWindowMs,
    }, 'platform lost track of it', SYSTEM);
    if (!t.platformPostId) {
      await toUnknown();
      return;
    }
    const st = await conn.getStatus(this.d.credentials(account), t.platformPostId);
    switch (st.state) {
      case 'published':
        return this.confirm(t, account, conn, expect, st.platformPostId ?? t.platformPostId, st.permalink ?? t.permalink);
      case 'processing': {
        if (st.error?.affectsAccount && account.status === 'active') await this.breakAccount(account, toError(st.error));
        const hold = st.error?.class === 'policy_hold';
        const wait = hold ? this.cfg.policyHoldPollMs : Math.min(this.cfg.processingPollCapMs, this.cfg.processingPollMs * 2 ** (t.pollCount + 1));
        await s.update(t.id, expect, null, {
          nextCheckAt: now + wait, pollCount: t.pollCount + 1, lastError: hold && st.error ? toError(st.error) : t.lastError,
        }, hold ? 'platform hold' : 'still processing', SYSTEM);
        return;
      }
      case 'failed':
        return this.onError(t, account, conn, expect, st.error ?? {
          class: 'permanent', code: 'engine.processing_failed', ownerMessage: `${labelOf(account)} couldn't finish processing this post.`,
          ownerAction: 'Press Retry. If it fails again, contact support.', mayHavePublished: false,
        });
      case 'not_found':
        await toUnknown();
    }
  }

  private async recoverLease(t: EngineTarget): Promise<void> {
    const now = await this.store.now();
    await this.store.update(t.id, { status: 'publishing', claimToken: t.claimToken }, 'outcome_unknown', {
      ...RELEASE, nextCheckAt: now, checkDeadline: now + this.cfg.checkWindowMs,
      lastError: { class: 'retryable', code: 'engine.worker_lost', message: "We lost contact with the publishing job, so we're checking whether the post went up.", action: 'Nothing to do yet.', affectsAccount: false },
    }, 'publishing job stopped responding', SYSTEM);
  }

  // ---------- alerts ----------

  /** Raise the right alert for a failed or at-risk target and mark it alerted. */
  private async raiseFor(t: EngineTarget, account?: EngineAccount): Promise<void> {
    const s = this.store;
    const a = account ?? (await s.getAccount(t.accountId));
    if (!a || !t.lastError) return;
    this.crash('alerting');
    if (t.lastError.affectsAccount) {
      // Done here rather than in fail() so a crash between the two can't leave the account marked healthy.
      if (t.status === 'failed') await this.breakAccount(a, t.lastError);
      const waiting = (await s.listTargets({ accountId: a.id, statuses: ['at_risk', 'failed'] })).filter((x) => x.lastError?.affectsAccount);
      const { alert, created } = await s.openAlert(accountAlert(a, t.lastError, waiting.length));
      if (created) await this.notify(alert.id, alert);
      const now = await s.now();
      for (const w of waiting) {
        if (w.alertedAt === null) await s.update(w.id, { status: w.status, generation: w.generation }, null, { alertedAt: now }, 'alerted', SYSTEM);
      }
      return;
    }
    const { alert, created } = await s.openAlert(targetAlert(a, t, t.lastError));
    if (created) await this.notify(alert.id, alert);
    await s.update(t.id, { status: t.status, generation: t.generation }, null, { alertedAt: await s.now() }, 'alerted', SYSTEM);
  }

  /** Assisted accounts: at post time the post waits for the owner instead of calling a connector. */
  private async handToOwner(t: EngineTarget, account: EngineAccount): Promise<RunOutcome> {
    const u = await this.store.update(t.id, { status: 'scheduled', generation: t.generation }, 'awaiting_owner',
      { ...RELEASE, alertedAt: null }, 'the owner posts this one by hand', SYSTEM);
    if (!u) return 'lost_race';
    await this.remindOwner(u, account);
    return 'done';
  }

  private async remindOwner(t: EngineTarget, account?: EngineAccount): Promise<void> {
    const s = this.store;
    const a = account ?? (await s.getAccount(t.accountId));
    if (!a) return;
    // The owner may have marked it posted, or skipped it, in the moment since it was handed over: read
    // the row again, and never remind anyone about a post that is no longer waiting for them.
    const fresh = await s.getTarget(t.id);
    if (!fresh || fresh.status !== 'awaiting_owner') return;
    const { alert, created } = await s.openAlert(yourTurnAlert(a, fresh));
    if (created) await this.notify(alert.id, alert);
    const u = await s.update(fresh.id, { status: 'awaiting_owner', generation: fresh.generation }, null, { alertedAt: await s.now() }, 'owner reminded', SYSTEM);
    if (!u && (await s.getTarget(fresh.id))?.status !== 'awaiting_owner') await s.resolveAlerts({ targetId: fresh.id });
  }

  private async notify(alertId: string, alert: Parameters<Notifier['send']>[0]): Promise<void> {
    if (await this.d.notifier.send(alert)) await this.store.markNotified(alertId);
  }

  private async info(a: AlertInput): Promise<void> {
    await this.store.openAlert(a);
  }

  // ---------- helpers ----------

  async enqueue(t: EngineTarget, runAt = t.dueAt): Promise<void> {
    const seq = t.jobSeq + 1;
    const runId = await this.d.queue.enqueue({ targetId: t.id, generation: t.generation }, runAt, `${t.id}:${t.generation}:${seq}`);
    await this.store.update(t.id, { status: 'scheduled', generation: t.generation }, null, { jobSeq: seq, jobDueAt: t.dueAt, jobRunId: runId }, 'job queued', SYSTEM);
  }

  private input(t: EngineTarget, account: EngineAccount): TargetInput {
    // The account's own caption limit (X Premium, a Mastodon server's setting) is checked in place of the platform's.
    // Tagged people (@[Name]) become this platform's handles, in the words and in each part of a thread.
    const parts = partsFor(t, account);
    const overrides = { ...t.overrides, ...(account.captionMax ? { captionMax: account.captionMax } : {}), ...(parts ? { parts } : {}) };
    return {
      targetId: t.id, accountId: t.accountId, postType: t.postType,
      caption: sentWordsOf(t.overrides, t.generation)?.caption ?? resolveTags(t.caption, account.platform, account.tags), overrides,
      media: t.media, disclosure: t.disclosure, scheduledAt: new Date(t.scheduledAt).toISOString(),
    };
  }

  private crash(at: CrashPoint): void {
    this.d.hooks?.crashPoint?.(at);
  }

  private async safe(fn: () => Promise<unknown>, where: string): Promise<void> {
    try {
      await fn();
    } catch (e) {
      if (isFatal(e)) throw e;
      this.d.hooks?.onError?.(e, where);
    }
  }
}

function toError(e: PlatformError): TargetError {
  return { class: e.class, code: e.code, message: e.ownerMessage, action: e.ownerAction, affectsAccount: e.affectsAccount === true };
}

const labelOf = (a: EngineAccount) => PLATFORM_LABELS[a.platform];

/** A post that may be up on a platform Own Your Post cannot search: a person looks, so it is never sent twice. */
function cannotCheck(err: TargetError, label: string): TargetError {
  return {
    class: 'user_fixable', code: err.code, affectsAccount: false,
    message: `${label} did not answer clearly, and this post may already be up. Own Your Post cannot check ${label} for it, so it did not send it again.`,
    action: `Look on ${label}. If the post is there, cancel it here. If it is not, press Retry.`,
  };
}
