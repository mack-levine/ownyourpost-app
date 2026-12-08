import { getCapabilities } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { bucketRules, planQuotaMoves, takeAll, targetPriority, type BucketState } from './limiter';
import { backoffMs, DEFAULT_RETRY, retryDeadline } from './retry';

describe('token buckets', () => {
  const rule = { key: 'account:a:posts', capacity: 3, refillPerMs: 1 / 1000 };

  it('allows a burst up to capacity, then reports the wait', () => {
    let states = new Map<string, BucketState>();
    for (let i = 0; i < 3; i++) {
      const r = takeAll(states, [rule], 0);
      expect(r.ok).toBe(true);
      if (r.ok) states = r.states;
    }
    const r = takeAll(states, [rule], 0);
    expect(r).toEqual({ ok: false, waitMs: 1000 });
    expect(takeAll(states, [rule], 1000).ok).toBe(true);
  });

  it('takes from all buckets or none', () => {
    const app = { key: 'app:x:posts', capacity: 1, refillPerMs: 1 / 60_000 };
    let states = new Map<string, BucketState>();
    const first = takeAll(states, [rule, app], 0);
    expect(first.ok).toBe(true);
    if (first.ok) states = first.states;
    const second = takeAll(states, [rule, app], 0);
    expect(second).toEqual({ ok: false, waitMs: 60_000 });
    expect(states.get(rule.key)!.tokens).toBe(2); // the account bucket was not charged for the refused call
  });

  it('builds rules from numeric quota and skips api_reported ones', () => {
    const rules = bucketRules(getCapabilities('x'), 'acct1');
    expect(rules.map((r) => r.key).sort()).toEqual(['account:acct1:media_upload', 'account:acct1:posts', 'app:x:posts']);
    expect(bucketRules(getCapabilities('facebook_page'), 'a').every((r) => r.key.startsWith('account:'))).toBe(true);
  });
});

describe('quota planner', () => {
  const reset = 10_000_000;
  it('keeps the highest priority, then the earliest, and moves the rest past the reset in order', () => {
    const moves = planQuotaMoves([
      { id: 'evergreen-agent', dueAt: 100, priority: 0 },
      { id: 'owner', dueAt: 200, priority: 1 },
      { id: 'offer', dueAt: 300, priority: 3 },
      { id: 'owner-late', dueAt: 400, priority: 1 },
      { id: 'after-reset', dueAt: reset + 5, priority: 0 },
    ], 2, reset);
    expect(moves).toEqual([
      { id: 'evergreen-agent', newDueAt: reset + 60_000 },
      { id: 'owner-late', newDueAt: reset + 120_000 },
    ]);
  });

  it('moves nothing when the quota fits', () => {
    expect(planQuotaMoves([{ id: 'a', dueAt: 1, priority: 0 }], 1, reset)).toEqual([]);
  });

  it('owner and time-sensitive posts outrank agent evergreen posts', () => {
    expect(targetPriority({ scheduledBy: 'user', timeSensitive: true })).toBeGreaterThan(targetPriority({ scheduledBy: 'user', timeSensitive: false }));
    expect(targetPriority({ scheduledBy: 'user', timeSensitive: false })).toBeGreaterThan(targetPriority({ scheduledBy: 'agent', timeSensitive: false }));
  });
});

describe('retry timing', () => {
  it('full jitter stays under an exponentially growing ceiling, capped at 10 minutes', () => {
    expect(backoffMs(0, () => 0.999)).toBeLessThan(30_000);
    expect(backoffMs(3, () => 0.999)).toBeLessThan(240_000);
    expect(backoffMs(20, () => 0.999)).toBeLessThan(DEFAULT_RETRY.capMs);
    expect(backoffMs(0, () => 0)).toBe(1000);
  });

  it('Retry-After is a floor', () => {
    expect(backoffMs(0, () => 0, DEFAULT_RETRY, 90_000)).toBe(90_000);
  });

  it('stops 2 hours after the first attempt, or 30 minutes after the slot for time-sensitive posts', () => {
    expect(retryDeadline(1000, 0, false)).toBe(1000 + 2 * 3_600_000);
    expect(retryDeadline(1000, 0, true)).toBe(30 * 60_000);
  });
});
