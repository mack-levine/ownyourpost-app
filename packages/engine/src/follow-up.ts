// Follow-up replies (migration 0072): once a post is out, its follow-up goes out as a reply under it, on each account
// that can reply. Words longer than the platform takes go out as a short chain of replies, each under the one before.
//
// Never sent twice: the database hands a send to one run at a time (a lease), and a send whose answer was lost is
// recorded as "unknown" for a person to look at, never tried again. Only a refusal that proves nothing went out
// (a rate limit, a busy platform) is tried again later, up to MAX_ATTEMPTS times.
import {
  captionRule, resolveTags, splitThread, type Connector, type PlatformError, type TargetInput,
} from '@sentstamp/connectors';
import type { BucketRule } from './limiter';
import type { EngineAccount } from './types';

export const FOLLOW_UP_PLATFORMS: ReadonlySet<string> = new Set(['x', 'bluesky', 'mastodon', 'threads']);
/** Our own cap on how many replies one follow-up becomes after splitting. */
export const MAX_FOLLOW_UP_PARTS = 5;
export const MAX_ATTEMPTS = 5;

export interface FollowUpJob {
  targetId: string;
  accountId: string;
  platform: string;
  /** The post to reply under: the last part of a thread, or the post itself. */
  parentId: string;
  /** The first post of the thread (the post itself). */
  rootId: string;
  body: string;
  /** Claims so far, this one included. */
  attempts: number;
  /** Fixed for the life of the send; part of the idempotency key Bluesky and Mastodon use. */
  firstDueAt: number;
}

export type FollowUpOutcome =
  | { status: 'sent'; replyIds: string[]; permalink: string | null }
  | { status: 'failed' | 'unknown'; replyIds: string[]; permalink: string | null; error: string }
  | { status: 'waiting'; retryAt: number; error: string; /** Nothing reached the platform: this claim isn't a try. */ notTried?: boolean };

export interface FollowUpStore {
  now(): Promise<number>;
  claim(limit: number, leaseSeconds: number): Promise<FollowUpJob[]>;
  finish(targetId: string, outcome: FollowUpOutcome): Promise<boolean>;
  getAccount(id: string): Promise<EngineAccount | null>;
  takeTokens(rules: BucketRule[]): Promise<{ ok: true } | { ok: false; waitMs: number }>;
}

export interface FollowUpDeps {
  store: FollowUpStore;
  connector: (platform: EngineAccount['platform']) => Connector;
  credentials: (account: EngineAccount) => Parameters<Connector['publish']>[0];
  limits: (connector: Connector, accountId: string) => BucketRule[];
  onError?: (e: unknown, targetId: string) => void;
}

/** The replies one follow-up becomes on this account: tagged people resolved, split to fit. Null when too long. */
export function followUpParts(body: string, account: Pick<EngineAccount, 'platform' | 'tags' | 'captionMax'>): string[] | null {
  const words = resolveTags(body.trim(), account.platform, account.tags);
  const rule = captionRule(account.platform, 'text', { captionMax: account.captionMax ?? null });
  if (!rule || !words) return null;
  const parts = splitThread(words, rule, { numbered: false });
  return parts.length && parts.length <= MAX_FOLLOW_UP_PARTS ? parts : null;
}

const backoffMs = (attempts: number) => Math.min(60, 5 * 2 ** Math.max(0, attempts - 1)) * 60_000;

/**
 * Sends every follow-up that is due, one at a time: each is claimed just before it is sent, so a run the host stops
 * leaves nothing claimed but unsent. Stops claiming once `stopAt` (ms, the store's clock) has passed.
 * Returns how many it finished (sent, failed or unknown).
 */
export async function runFollowUps(d: FollowUpDeps, opts: { limit?: number; leaseSeconds?: number; stopAt?: number } = {}): Promise<number> {
  let n = 0;
  for (let i = 0; i < (opts.limit ?? 20); i++) {
    if (opts.stopAt !== undefined && (await d.store.now()) >= opts.stopAt) break;
    const [job] = await d.store.claim(1, opts.leaseSeconds ?? 120);
    if (!job) break;
    let outcome: FollowUpOutcome;
    try {
      outcome = await sendOne(d, job);
    } catch (e) {
      // Something broke in our own code or the database mid-send: the reply may be out. Never send it again.
      d.onError?.(e, job.targetId);
      outcome = { status: 'unknown', replyIds: [], permalink: null, error: 'Something went wrong while sending this reply, so it may or may not have gone out. Own Your Post did not send it again. Look under the post.' };
    }
    if (await d.store.finish(job.targetId, outcome) && outcome.status !== 'waiting') n++;
  }
  return n;
}

async function sendOne(d: FollowUpDeps, job: FollowUpJob): Promise<FollowUpOutcome> {
  const fail = (error: string): FollowUpOutcome => ({ status: 'failed', replyIds: [], permalink: null, error });
  if (!FOLLOW_UP_PLATFORMS.has(job.platform)) return fail('Own Your Post can’t reply on this platform yet.');
  const account = await d.store.getAccount(job.accountId);
  if (!account || account.status !== 'active') return fail('The account is disconnected. Reconnect it; the reply was not sent.');
  if (account.publishMode === 'assisted') return fail('You post to this account by hand, so Own Your Post did not reply.');
  const parts = followUpParts(job.body, account);
  if (!parts) return fail(`The reply is too long for ${account.platform === 'x' ? 'X' : account.platform}. Shorten it, then turn it on again.`);
  // A Threads video can be recorded by its container id when Threads said "published" without naming the post.
  // A reply needs the post's own id, so say so rather than send something Threads would refuse.
  if (account.platform === 'threads' && (job.parentId.startsWith('container:') || job.rootId.startsWith('container:'))) {
    return fail('Threads didn’t tell Own Your Post which post this was, so it can’t reply under it. Reply in the Threads app.');
  }
  const conn = d.connector(account.platform);

  const ids: string[] = [];
  let permalink: string | null = null;
  let parent = job.parentId;
  for (const [i, words] of parts.entries()) {
    const take = await d.store.takeTokens(d.limits(conn, account.id));
    if (!take.ok) {
      if (i === 0) return { status: 'waiting', retryAt: (await d.store.now()) + take.waitMs + 1000, error: 'Waiting for the platform’s posting limit.', notTried: true };
      return partial(ids, permalink, i, parts.length, 'The platform’s posting limit was reached.');
    }
    const input: TargetInput = {
      targetId: job.targetId, accountId: account.id, postType: 'text', caption: words, media: [], disclosure: {},
      overrides: { replyTo: { id: parent, rootId: job.rootId } },
      scheduledAt: new Date(job.firstDueAt).toISOString(),
    };
    let r;
    try {
      r = await conn.publish(d.credentials(account), input, `followup:${job.targetId}:${i}`);
    } catch (thrown) {
      r = { ok: false as const, error: conn.classifyError({ thrown }) };
    }
    if (!r.ok) {
      const e: PlatformError = r.error;
      const said = e.code === 'threads.permission_missing'
        // Accounts connected before replies were allowed have no reply permission: Threads refuses, nothing went out.
        ? 'Threads hasn’t let Own Your Post reply on this account yet. Connect Threads again on the Accounts page (it now asks to reply), then turn the reply on again.'
        : `${e.ownerMessage} ${e.ownerAction}`.trim();
      if (e.mayHavePublished) {
        return { status: 'unknown', replyIds: ids, permalink, error: `${progress(i, parts.length)}The platform didn’t answer clearly, so the reply may be up. Own Your Post did not send it again. Look under the post.` };
      }
      if (i === 0 && e.class === 'retryable' && job.attempts < MAX_ATTEMPTS) {
        return { status: 'waiting', retryAt: (await d.store.now()) + Math.max(e.retryAfterMs ?? 0, backoffMs(job.attempts)), error: said };
      }
      return i === 0 ? fail(said) : partial(ids, permalink, i, parts.length, said);
    }
    if (typeof r.platformPostId !== 'string' || !r.platformPostId) {
      // Up, but with no id to reply under: the next part would post on its own, so stop here.
      return { status: 'unknown', replyIds: ids, permalink, error: `${progress(i, parts.length)}The platform didn’t say which post the reply became, so Own Your Post stopped there. Look under the post.` };
    }
    ids.push(r.platformPostId);
    if (i === 0) permalink = r.permalink ?? null;
    parent = r.platformPostId;
  }
  return { status: 'sent', replyIds: ids, permalink };
}

const progress = (i: number, n: number) => (i === 0 ? '' : `${i === 1 ? 'Reply 1' : `Replies 1 to ${i}`} of ${n} went out. `);

function partial(ids: string[], permalink: string | null, i: number, n: number, why: string): FollowUpOutcome {
  return { status: 'failed', replyIds: ids, permalink, error: `${progress(i, n)}Reply ${i + 1} did not. ${why}`.trim() };
}

// ---------- the store over the 0072 SQL functions ----------

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown[]>;

export function pgFollowUpStore(rpc: Rpc, base: Pick<FollowUpStore, 'now' | 'getAccount' | 'takeTokens'>): FollowUpStore {
  return {
    now: () => base.now(),
    getAccount: (id) => base.getAccount(id),
    takeTokens: (rules) => base.takeTokens(rules),
    async claim(limit, leaseSeconds) {
      const rows = (await rpc('follow_up_claim', { p_limit: limit, p_lease_seconds: leaseSeconds })) as Record<string, unknown>[];
      return rows.filter((r) => r && r.target_id).map((r) => ({
        targetId: String(r.target_id), accountId: String(r.account_id), platform: String(r.platform),
        parentId: String(r.parent_id), rootId: String(r.root_id), body: String(r.body ?? ''),
        attempts: Number(r.attempts), firstDueAt: Date.parse(String(r.first_due_at)),
      }));
    },
    async finish(targetId, o) {
      const rows = await rpc('follow_up_finish', {
        p_target_id: targetId, p_status: o.status,
        p_reply_ids: o.status === 'waiting' ? [] : o.replyIds, p_permalink: o.status === 'waiting' ? null : o.permalink,
        p_error: o.status === 'sent' ? null : o.error, p_retry_at: o.status === 'waiting' ? new Date(o.retryAt).toISOString() : null,
        p_not_tried: o.status === 'waiting' && o.notTried === true,
      });
      return rows[0] === true;
    },
  };
}
