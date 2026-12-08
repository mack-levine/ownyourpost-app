// Trigger.dev v4 tasks for the publishing engine. Not run yet (no Trigger.dev account); they must typecheck only.
import { queue, schedules, task } from '@trigger.dev/sdk';
import { z } from 'zod';
import { createWorkerEngine, PUBLISH_TASK } from '../worker';

const publishJob = z.object({ targetId: z.uuid(), generation: z.number().int().min(0) });

/** The delayed job for one target. Safe to run twice, early, late or for an old generation. */
export const publishTarget = task({
  id: PUBLISH_TASK,
  maxDuration: 600,
  // The engine handles platform retries itself; a crashed run is retried once and the sweeper covers the rest.
  retry: { maxAttempts: 2 },
  run: async (payload: z.infer<typeof publishJob>) => {
    const outcome = await createWorkerEngine().runJob(publishJob.parse(payload));
    return { outcome };
  },
});

// One sweep at a time; a second wake while one runs waits rather than doubling the work.
const sweeps = queue({ name: 'publish-sweeps', concurrencyLimit: 1 });

/**
 * Pre-flight, missing jobs, expired leases, uncertain outcomes, processing polls, unsent alerts.
 * Started by Supabase's every-minute engine_wake() only when engine_sweep_needed() finds work, so the free
 * plan's monthly credit isn't spent on empty minutes (migration 0008).
 */
export const publishSweeper = task({
  id: 'publish-sweeper',
  queue: sweeps,
  maxDuration: 300,
  run: async () => {
    await createWorkerEngine().sweep();
  },
});

/** Safety net in case the database's scheduler stops: a full sweep every hour. */
export const publishSweeperHourly = schedules.task({
  id: 'publish-sweeper-hourly',
  cron: '0 * * * *',
  queue: sweeps,
  maxDuration: 300,
  run: async () => {
    await createWorkerEngine().sweep();
  },
});
