// The native reply worker: store comments, match them, send within budget, record what Instagram said.
// Every rule lives in SQL (supabase/migrations/0064_replies.sql); this file only moves work between the database and
// the transport. Safe to run in several workers at once: claims are leased with SKIP LOCKED, the hourly budget is
// counted under a per-account lock, and a reply in flight is never handed out twice.
import type { CommentEvent } from './meta-webhook';
import type { ReplyTransport } from './transport';

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown[]>;

export interface NativeSettings {
  /** Our own cap per Instagram account per rolling hour. Meta documented 750 for posts and Reels (2026-12-16). */
  hourlyCap: number;
  batch: number;
  /** How long a comment on a post whose final id is unknown may wait. */
  quarantineMinutes: number;
  /** Meta's window for a private reply is 7 days; we stop short of it by this margin for clock skew. */
  marginMinutes: number;
  leaseSeconds: number;
}
export const DEFAULTS: NativeSettings = { hourlyCap: 200, batch: 50, quarantineMinutes: 30, marginMinutes: 30, leaseSeconds: 120 };

const iv = (s: number) => `${Math.round(s)} seconds`;

/** Stores comments before the webhook is answered. Returns how many were new. */
export async function receive(rpc: Rpc, events: CommentEvent[]): Promise<number> {
  let n = 0;
  for (const e of events) {
    const [stored] = await rpc('replies_comment_receive', {
      p_account: e.account, p_comment: e.comment, p_media: e.media, p_actor_hash: e.actorHash, p_parent: e.parent,
      p_word: e.word, p_from_owner: e.fromOwner, p_created: e.createdAt,
    });
    if (stored === true || (stored as { replies_comment_receive?: boolean })?.replies_comment_receive === true) n++;
  }
  return n;
}

export interface RunResult { timed: number; matched: number; sent: number; accepted: number; retried: number; rejected: number; unknown: number; expired: number }

/**
 * One pass. `owner` names this worker for its leases. A transport that throws after a call may have left is recorded
 * as "unknown" and never retried.
 */
export async function runOnce(rpc: Rpc, transport: ReplyTransport, owner: string, s: NativeSettings = DEFAULTS): Promise<RunResult> {
  const out: RunResult = { timed: 0, matched: 0, sent: 0, accepted: 0, retried: 0, rejected: 0, unknown: 0, expired: 0 };
  out.expired = Number(first(await rpc('replies_expire_leases', {})) ?? 0);
  // Comments without a creation time: read it, or skip them with a reason.
  const open = await rpc('replies_untimed', { p_limit: s.batch }) as { id: number; provider_account_id: string; comment_id: string }[];
  for (const e of open.filter((x) => x && x.id != null)) {
    const at = await transport.commentCreatedAt(e.provider_account_id, e.comment_id).catch(() => null);
    await rpc('replies_comment_time', { p_id: e.id, p_created: at });
    out.timed++;
  }
  out.matched = Number(first(await rpc('replies_match', {
    p_limit: s.batch, p_quarantine: iv(s.quarantineMinutes * 60), p_window: '7 days', p_margin: iv(s.marginMinutes * 60),
  })) ?? 0);
  const claimed = await rpc('replies_claim', {
    p_owner: owner, p_lease: iv(s.leaseSeconds), p_hourly: s.hourlyCap, p_limit: s.batch, p_window: '7 days', p_margin: iv(s.marginMinutes * 60),
  }) as { id: number; provider_account_id: string; comment_id: string; message_text: string }[];
  for (const d of claimed.filter((x) => x && x.id != null)) {
    out.sent++;
    let r;
    try {
      r = await transport.send({ accountId: d.provider_account_id, commentId: d.comment_id, text: d.message_text });
    } catch {
      r = { outcome: 'unknown' as const, reason: 'the sender failed after the request may have left' };
    }
    await rpc('replies_finish', {
      p_id: d.id, p_owner: owner, p_outcome: r.outcome, p_message_id: r.outcome === 'accepted' ? r.messageId : null,
      p_reason: r.outcome === 'accepted' ? null : r.reason, p_retry_after: r.outcome === 'retry' ? iv(r.retryAfterSeconds) : null,
    });
    if (r.outcome === 'accepted') out.accepted++;
    else if (r.outcome === 'retry') out.retried++;
    else if (r.outcome === 'rejected') out.rejected++;
    else out.unknown++;
  }
  return out;
}

function first(rows: unknown[]): unknown {
  const r = rows[0];
  if (r && typeof r === 'object') return Object.values(r)[0];
  return r;
}
