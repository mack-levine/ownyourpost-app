import { describe, expect, it } from 'vitest';
import { createRng, DEFAULT_BEHAVIOR, drawFault, mulberry32, resolveFault, scenario, SCENARIOS } from './scenarios';

describe('seeded PRNG', () => {
  it('repeats for the same seed and stays in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(xs.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(new Set(xs).size).toBeGreaterThan(990);
  });

  it('gives independent streams per key', () => {
    expect(createRng(1, 'a')()).toBe(createRng(1, 'a')());
    expect(createRng(1, 'a')()).not.toBe(createRng(1, 'b')());
    expect(createRng(1, 'a')()).not.toBe(createRng(2, 'a')());
  });
});

describe('scenarios', () => {
  it('has the named presets', () => {
    expect(Object.keys(SCENARIOS)).toEqual(expect.arrayContaining(['healthy', 'flaky', 'chaos', 'slow', 'tight_quota']));
    expect(scenario('healthy')).toEqual(DEFAULT_BEHAVIOR);
    expect(scenario('chaos', { honorIdempotency: true }).honorIdempotency).toBe(true);
  });

  it('draws faults close to the configured rates', () => {
    const rng = mulberry32(7);
    const b = scenario('chaos');
    const counts: Record<string, number> = {};
    for (let i = 0; i < 20_000; i++) {
      const k = drawFault(rng, b).kind;
      counts[k] = (counts[k] ?? 0) + 1;
    }
    expect((counts.server_error ?? 0) / 20_000).toBeCloseTo(0.1, 1);
    expect((counts.ok ?? 0) / 20_000).toBeCloseTo(0.48, 1);
  });

  it('fills fault defaults from the behavior', () => {
    const b = scenario('healthy', { maybePublishedShare: 1, storedWhenMaybe: 1, retryAfterMs: 5000 });
    expect(resolveFault({ kind: 'server_error' }, mulberry32(1), b)).toEqual({ kind: 'server_error', mayHavePublished: true, stored: true });
    expect(resolveFault({ kind: 'rate_limit' }, mulberry32(1), b)).toEqual({ kind: 'rate_limit', retryAfterMs: 5000 });
    expect(resolveFault({ kind: 'server_error', mayHavePublished: false }, mulberry32(1), b)).toEqual({ kind: 'server_error', mayHavePublished: false, stored: false });
  });
});
