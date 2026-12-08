// M3 evidence: 1,000 posts across 50 fake accounts with random platform failures, lost and duplicated jobs,
// process crashes and restarts, and clock skew between the database, the queue and the platforms.
import { describe, expect, it } from 'vitest';
import { MemoryStore } from './memory-store';
import { judge, runChaos } from './sim';

describe('chaos: 1,000 posts, 50 accounts', () => {
  it('ends with zero lost posts and zero duplicates', async () => {
    let clock = 0;
    const report = await runChaos(new MemoryStore(() => clock), { seed: 20261030 }, async (ms) => { clock = ms; });
    const v = judge(report);
    console.warn(JSON.stringify({
      counts: v.counts, latencyMs: v.latency, queue: report.queue, crashes: report.crashes, owner: report.ownerActions,
      attempts: report.snapshot.attempts.length, platformPosts: report.platformPosts.length,
      alerts: report.snapshot.alerts.length, transitions: report.snapshot.transitions.length,
    }));
    expect(report.unexpectedErrors).toEqual([]);
    expect(report.snapshot.targets).toHaveLength(1000);
    expect(v.lost).toEqual([]);
    expect(v.duplicates).toBe(0);
    expect(v.ghosts).toEqual([]);
    expect(v.missing).toEqual([]);
    expect(v.early).toEqual([]);
    expect(v.silentFailures).toEqual([]);
    expect(v.latency.p99).toBeLessThanOrEqual(60_000);
  }, 300_000);
});
