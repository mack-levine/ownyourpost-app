// Owner-facing alert wording and the daily digest. Every failure produces an alert; this file decides what it says.
import { PLATFORM_LABELS } from '@sentstamp/connectors';
import type { AlertInput, EngineAccount, EngineTarget, TargetError } from './types';

const posts = (n: number) => `${n} post${n === 1 ? ' is' : 's are'} waiting.`;

export function accountLabel(a: EngineAccount): string {
  return `${a.workspaceName}'s ${PLATFORM_LABELS[a.platform]} account @${a.handle}`;
}

/** One open alert per account problem; the count of waiting posts is refreshed each time it reopens. */
export function accountAlert(a: EngineAccount, err: TargetError, waiting: number): AlertInput {
  return {
    workspaceId: a.workspaceId, accountId: a.id, targetId: null,
    dedupeKey: `account:${a.id}`, severity: 'red', code: err.code,
    message: err.code.endsWith('token_expired')
      ? `${PLATFORM_LABELS[a.platform]} disconnected ${a.workspaceName}'s account @${a.handle}. ${posts(waiting)}`
      : `${err.message} This affects ${accountLabel(a)}. ${posts(waiting)}`,
    action: err.action,
  };
}

/** A single post that failed or is at risk. */
export function targetAlert(a: EngineAccount, t: EngineTarget, err: TargetError): AlertInput {
  return {
    workspaceId: a.workspaceId, accountId: a.id, targetId: t.id,
    dedupeKey: `target:${t.id}`, severity: 'red', code: err.code,
    message: `A post for ${accountLabel(a)} didn't go out. ${err.message}`,
    action: err.action,
  };
}

export const YOUR_TURN = 'assisted.your_turn';

/** Assisted accounts: the post is due and the owner puts it up by hand. Pushed like a failure, but amber. */
export function yourTurnAlert(a: EngineAccount, t: EngineTarget): AlertInput {
  return {
    workspaceId: a.workspaceId, accountId: a.id, targetId: t.id,
    dedupeKey: `turn:${t.id}`, severity: 'amber', code: YOUR_TURN,
    message: `Time to post on ${accountLabel(a)}. The caption is ready to copy.`,
    action: `Open ${PLATFORM_LABELS[a.platform]}, post it, then press Mark as posted.`,
  };
}

/** Information only: the engine moved a post to stay inside a platform's posting limit. */
export function movedAlert(a: EngineAccount, t: EngineTarget, newDueAt: number, tz = 'UTC'): AlertInput {
  const when = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(newDueAt);
  return {
    workspaceId: a.workspaceId, accountId: a.id, targetId: t.id,
    dedupeKey: `moved:${t.id}`, severity: 'info', code: 'engine.quota_moved',
    message: `${PLATFORM_LABELS[a.platform]}'s posting limit for ${accountLabel(a)} would be used up, so we moved this post to ${when}.`,
    action: 'Keep the new time or pick another.',
  };
}

// ---------- Daily digest ----------

export interface Digest {
  published: EngineTarget[];
  failed: EngineTarget[];
  atRisk: EngineTarget[];
  tokensExpiring: EngineAccount[];
  quotaNearlyUsed: { account: EngineAccount; used: number; limit: number }[];
}

const DAY = 86_400_000;

export function buildDigest(
  targets: readonly EngineTarget[], accounts: readonly EngineAccount[], now: number,
  quota: ReadonlyMap<string, { used: number; limit: number | null }> = new Map(),
): Digest {
  const since = now - DAY;
  return {
    published: targets.filter((t) => t.status === 'published' && (t.publishedAt ?? 0) >= since),
    failed: targets.filter((t) => t.status === 'failed'),
    atRisk: targets.filter((t) => t.status === 'at_risk'),
    tokensExpiring: accounts.filter((a) => a.tokenExpiresAt !== null && a.tokenExpiresAt - now <= 7 * DAY),
    quotaNearlyUsed: accounts.flatMap((a) => {
      const q = quota.get(a.id);
      return q && q.limit !== null && q.limit > 0 && q.used / q.limit >= 0.8 ? [{ account: a, used: q.used, limit: q.limit }] : [];
    }),
  };
}
