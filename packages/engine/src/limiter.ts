// Token buckets per platform app and per account, plus the quota planner that moves posts
// before publish time instead of letting them fail. Spec: docs/spec/connectors.md, "Rate limits and quota".
import type { PlatformCapabilities, QuotaRule } from '@sentstamp/connectors';

export interface BucketRule {
  key: string;          // 'app:<platform>:<bucket>' or 'account:<accountId>:<bucket>'
  capacity: number;
  refillPerMs: number;
}

export interface BucketState {
  tokens: number;
  updatedAt: number;
}

const WINDOW_MS: Record<QuotaRule['window'], number> = {
  per_minute: 60_000,
  per_15_min: 15 * 60_000,
  per_hour: 60 * 60_000,
  rolling_24h: 86_400_000,
  calendar_day_pt: 86_400_000,
  calendar_day_utc: 86_400_000,
};

/** Bucket rules from a platform's numeric quota rules. 'api_reported' limits are handled by the quota planner. */
export function bucketRules(caps: PlatformCapabilities, accountId: string): BucketRule[] {
  return caps.quota.flatMap((q) => {
    if (q.limit === 'api_reported') return [];
    const key = q.scope === 'app' ? `app:${caps.platform}:${q.bucket}` : `account:${accountId}:${q.bucket}`;
    return [{ key, capacity: q.limit, refillPerMs: q.limit / WINDOW_MS[q.window] }];
  });
}

export function refill(state: BucketState | undefined, rule: BucketRule, now: number): BucketState {
  if (!state) return { tokens: rule.capacity, updatedAt: now };
  const elapsed = Math.max(0, now - state.updatedAt);
  return { tokens: Math.min(rule.capacity, state.tokens + elapsed * rule.refillPerMs), updatedAt: Math.max(now, state.updatedAt) };
}

export type TakeResult = { ok: true; states: Map<string, BucketState> } | { ok: false; waitMs: number };

/** Take one token from every bucket, or none. On refusal, waitMs is when the emptiest bucket has one again. */
export function takeAll(current: ReadonlyMap<string, BucketState>, rules: readonly BucketRule[], now: number): TakeResult {
  const next = new Map<string, BucketState>();
  let waitMs = 0;
  for (const r of rules) {
    const s = refill(current.get(r.key), r, now);
    if (s.tokens < 1) waitMs = Math.max(waitMs, Math.ceil((1 - s.tokens) / r.refillPerMs));
    next.set(r.key, s);
  }
  if (waitMs > 0) return { ok: false, waitMs };
  for (const [k, s] of next) next.set(k, { ...s, tokens: s.tokens - 1 });
  return { ok: true, states: next };
}

// ---------- Quota planner ----------

export interface QuotaCandidate {
  id: string;
  dueAt: number;
  priority: number;     // higher keeps its slot
}

/** Owner-scheduled beats agent-scheduled; time-sensitive (offer, event) beats evergreen. */
export function targetPriority(t: { scheduledBy: 'user' | 'agent' | 'system' | 'api_key'; timeSensitive: boolean }): number {
  return (t.timeSensitive ? 2 : 0) + (t.scheduledBy === 'agent' ? 0 : 1);
}

/**
 * `remaining` posts fit before the quota resets at `resetsAt`. Keep the highest-priority (then earliest)
 * candidates due before the reset and move the rest to just after it, in their original order.
 */
export function planQuotaMoves(cands: readonly QuotaCandidate[], remaining: number, resetsAt: number, spacingMs = 60_000): { id: string; newDueAt: number }[] {
  const before = cands.filter((c) => c.dueAt < resetsAt);
  const keep = Math.max(0, remaining);
  if (before.length <= keep) return [];
  const ranked = [...before].sort((a, b) => b.priority - a.priority || a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  const moved = ranked.slice(keep).sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  return moved.map((c, i) => ({ id: c.id, newDueAt: resetsAt + (i + 1) * spacingMs }));
}
