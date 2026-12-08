// Running the engine with no job service: one short-lived process (a web request) sweeps, runs the jobs
// that are due, and waits in-process for any due in the next couple of minutes. Nothing here is durable,
// and nothing needs to be: the database holds every post's state, and the next wake's sweep re-creates any
// job a dead process dropped (the sweeper treats a job that is not live as missing).
import type { PublishEngine, RunOutcome } from './engine';
import type { JobQueue, PublishJob } from './types';

interface Held { runId: string; job: PublishJob; runAt: number }

/** Holds jobs in memory for the life of one run. One job per target: a newer enqueue replaces the older. */
export class InlineQueue implements JobQueue {
  private readonly held = new Map<string, Held>();

  async enqueue(job: PublishJob, runAt: number, key: string): Promise<string> {
    this.held.set(job.targetId, { runId: key, job, runAt });
    return key;
  }

  async isLive(runId: string): Promise<boolean> {
    for (const h of this.held.values()) if (h.runId === runId) return true;
    return false;
  }

  /** Removes and returns the jobs due by `now`, earliest first. */
  takeDue(now: number): PublishJob[] {
    const due = [...this.held.values()].filter((h) => h.runAt <= now).sort((a, b) => a.runAt - b.runAt);
    for (const h of due) this.held.delete(h.job.targetId);
    return due.map((h) => h.job);
  }

  size(): number { return this.held.size; }

  nextRunAt(): number | null {
    let next: number | null = null;
    for (const h of this.held.values()) if (next === null || h.runAt < next) next = h.runAt;
    return next;
  }
}

export interface InlineRunOptions {
  /** The database clock, in ms. */
  now: () => Promise<number>;
  sleep: (ms: number) => Promise<void>;
  /** Start no new wait and no new job once this much time has passed. Keep it well under the host's request limit. */
  budgetMs: number;
  /** Longest single wait before sweeping again, so work that appears meanwhile is picked up. */
  maxNapMs: number;
  /** Hard stop on loop turns, in case a job keeps re-queueing itself as due. */
  maxTurns?: number;
  onError?: (e: unknown, job: PublishJob) => void;
}

export interface InlineRunResult { sweeps: number; outcomes: RunOutcome[]; leftForNextWake: number }

/**
 * Sweep, run what is due, wait for what is due soon, repeat until nothing is held or the budget is spent.
 * A job due later than the budget allows is left for the next wake: by then it is overdue by seconds and
 * the sweep queues it again.
 */
export async function runInline(engine: PublishEngine, queue: InlineQueue, opts: InlineRunOptions): Promise<InlineRunResult> {
  const started = await opts.now();
  const outcomes: RunOutcome[] = [];
  let sweeps = 0;
  let left = 0;
  for (let turn = 0; turn < (opts.maxTurns ?? 40); turn++) {
    await engine.sweep();
    sweeps++;
    for (const job of queue.takeDue(await opts.now())) {
      // Out of time: leave the rest. They are overdue, so the next wake's sweep queues them again.
      if ((await opts.now()) > started + opts.budgetMs) { left++; continue; }
      try {
        outcomes.push(await engine.runJob(job));
      } catch (e) {
        // One broken job must not stop the others; the sweeper recovers whatever it left behind.
        opts.onError?.(e, job);
      }
    }
    const next = queue.nextRunAt();
    if (next === null || left > 0) break;
    const now = await opts.now();
    const wait = Math.max(0, next - now);
    if (now + wait > started + opts.budgetMs) break;
    if (wait > 0) await opts.sleep(Math.min(wait, opts.maxNapMs));
  }
  return { sweeps, outcomes, leftForNextWake: left + queue.size() };
}
