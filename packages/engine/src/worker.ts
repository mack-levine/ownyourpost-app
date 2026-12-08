// Production wiring for the engine: Supabase for state, Trigger.dev for jobs.
// Unverified: nothing here has run against a real Supabase project or Trigger.dev account.
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { runs, tasks } from '@trigger.dev/sdk';
import type { AccountCredentials, Connector, Platform } from '@sentstamp/connectors';
import { PublishEngine } from './engine';
import { PgStore, supabaseRpc } from './pg-store';
import type { EngineAccount, JobQueue, Notifier, PublishJob } from './types';

export const PUBLISH_TASK = 'publish-target';

// Statuses in which a run will still execute (Trigger.dev v4 run statuses).
const LIVE = new Set(['DELAYED', 'PENDING_VERSION', 'QUEUED', 'DEQUEUED', 'EXECUTING', 'WAITING']);

export class TriggerQueue implements JobQueue {
  async enqueue(job: PublishJob, runAt: number, key: string): Promise<string> {
    // The key is new on every enqueue (it carries a sequence number), so a finished run is never returned in place of a new one.
    const handle = await tasks.trigger(PUBLISH_TASK, job, { delay: new Date(runAt), idempotencyKey: key, idempotencyKeyTTL: '1h' });
    return handle.id;
  }

  async isLive(runId: string): Promise<boolean> {
    try {
      return LIVE.has((await runs.retrieve(runId)).status);
    } catch {
      return false;
    }
  }
}

/** Real connectors arrive in M4, one platform at a time. Until then publishing to a platform fails loudly. */
export function connectorFor(platform: Platform): Connector {
  throw new Error(`No ${platform} connector yet (M4).`);
}

/** Reads the account's token from Supabase Vault inside the job. Wired with the first real connector (M4). */
export function credentialsFor(account: EngineAccount): AccountCredentials {
  return {
    accountId: account.id,
    accessToken: async () => {
      throw new Error(`Token lookup for ${account.platform} is not built yet (M4).`);
    },
  };
}

let warned = false;
/** Email and push need a provider and the phone app (M5). Until then alerts show in the app only. */
export const inAppOnlyNotifier: Notifier = {
  async send() {
    if (!warned) {
      console.warn('Alert email and push are not configured; alerts are shown in the app only.');
      warned = true;
    }
    return false;
  },
};

export function createWorkerEngine(env: NodeJS.ProcessEnv = process.env): PublishEngine {
  const url = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set for the publishing jobs');
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return new PublishEngine({
    store: new PgStore(supabaseRpc(db)),
    queue: new TriggerQueue(),
    connector: connectorFor,
    credentials: credentialsFor,
    notifier: inAppOnlyNotifier,
    rng: Math.random,
    newToken: randomUUID,
  });
}
