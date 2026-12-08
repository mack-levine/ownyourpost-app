// Retry timing for retryable platform errors. Spec: docs/spec/connectors.md, "Retries".

export interface RetryPolicy {
  baseMs: number;            // first backoff ceiling
  capMs: number;             // largest backoff ceiling
  windowMs: number;          // give up this long after the first attempt
  timeSensitiveMs: number;   // or this long after the slot, for offers and events
}

export const DEFAULT_RETRY: RetryPolicy = {
  baseMs: 30_000,
  capMs: 10 * 60_000,
  windowMs: 2 * 60 * 60_000,
  timeSensitiveMs: 30 * 60_000,
};

/**
 * Exponential backoff with full jitter: a random wait in [0, min(cap, base * 2^n)].
 * A platform's Retry-After is a floor. `failures` counts earlier failures, starting at 0.
 */
export function backoffMs(failures: number, rng: () => number, policy: RetryPolicy = DEFAULT_RETRY, retryAfterMs?: number): number {
  const ceiling = Math.min(policy.capMs, policy.baseMs * 2 ** Math.min(failures, 30));
  const jittered = Math.floor(rng() * ceiling);
  return Math.max(jittered, retryAfterMs ?? 0, 1000);
}

/** When to stop retrying and mark the target failed. */
export function retryDeadline(firstAttemptAtMs: number, scheduledAtMs: number, timeSensitive: boolean, policy: RetryPolicy = DEFAULT_RETRY): number {
  return timeSensitive ? Math.max(scheduledAtMs + policy.timeSensitiveMs, firstAttemptAtMs) : firstAttemptAtMs + policy.windowMs;
}
