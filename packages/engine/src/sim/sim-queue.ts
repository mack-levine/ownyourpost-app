// A delayed-job queue with the failure modes of a real one: its clock is off from the database's,
// it drops jobs, it holds some forever while reporting them live, and it delivers some twice.
import type { JobQueue, PublishJob } from '../types';

export interface SimQueueOptions {
  skewMs: number;      // queue clock minus true time; positive fires early
  dropRate: number;    // job vanishes; isLive reports false
  stuckRate: number;   // job never fires; isLive still reports true
  dupRate: number;     // job is delivered twice at once
}

interface SimRun {
  runId: string;
  key: string;
  job: PublishJob;
  runAt: number;
  state: 'delayed' | 'fired' | 'dropped' | 'stuck';
}

export class SimQueue implements JobQueue {
  private readonly runs = new Map<string, SimRun>();
  private readonly byKey = new Map<string, string>();
  private seq = 0;
  stats = { enqueued: 0, dropped: 0, stuck: 0, duplicated: 0, fired: 0, dedupedByKey: 0 };

  constructor(private readonly rng: () => number, private readonly opts: SimQueueOptions) {}

  async enqueue(job: PublishJob, runAt: number, key: string): Promise<string> {
    const existing = this.byKey.get(key);
    if (existing) {
      this.stats.dedupedByKey++;
      return existing;
    }
    const runId = `run_${++this.seq}`;
    const r = this.rng();
    const state: SimRun['state'] = r < this.opts.dropRate ? 'dropped' : r < this.opts.dropRate + this.opts.stuckRate ? 'stuck' : 'delayed';
    if (state === 'dropped') this.stats.dropped++;
    if (state === 'stuck') this.stats.stuck++;
    this.stats.enqueued++;
    this.runs.set(runId, { runId, key, job: { ...job }, runAt, state });
    this.byKey.set(key, runId);
    return runId;
  }

  async isLive(runId: string): Promise<boolean> {
    const s = this.runs.get(runId)?.state;
    return s === 'delayed' || s === 'stuck';
  }

  /** True time the next delayed job fires, or Infinity. */
  nextFireAt(): number {
    let next = Infinity;
    for (const r of this.runs.values()) if (r.state === 'delayed') next = Math.min(next, r.runAt - this.opts.skewMs);
    return next;
  }

  /** Jobs that fire at or before `trueNow`, with duplicate deliveries included. */
  takeDue(trueNow: number): PublishJob[] {
    const out: PublishJob[] = [];
    for (const r of this.runs.values()) {
      if (r.state !== 'delayed' || r.runAt - this.opts.skewMs > trueNow) continue;
      r.state = 'fired';
      this.stats.fired++;
      out.push({ ...r.job });
      if (this.rng() < this.opts.dupRate) {
        this.stats.duplicated++;
        out.push({ ...r.job });
      }
    }
    return out;
  }

  /** A crashed run that the queue retries, as Trigger.dev does for a crashed attempt. */
  redeliver(job: PublishJob, atTrue: number): void {
    const runId = `run_${++this.seq}`;
    this.runs.set(runId, { runId, key: `${runId}:redelivery`, job: { ...job }, runAt: atTrue + this.opts.skewMs, state: 'delayed' });
  }
}
