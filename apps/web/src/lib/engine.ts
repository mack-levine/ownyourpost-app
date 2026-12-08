import 'server-only';
import { randomUUID } from 'node:crypto';
import { PgStore, PublishEngine, supabaseRpc } from '@sentstamp/engine';
import { adminClient } from '@/lib/supabase/admin';

// The publishing engine for owner actions from the web app (Mark as posted, Cancel). It never enqueues or
// publishes from here: the queue below drops jobs, and the sweeper creates the real ones from the database.
// Call only after lib/auth.ts has checked permission and that the target belongs to the workspace.
export function webEngine(): PublishEngine {
  return new PublishEngine({
    store: new PgStore(supabaseRpc(adminClient())),
    queue: { enqueue: async () => 'web-noop', isLive: async () => false },
    connector: () => { throw new Error('The web app does not publish; the worker does.'); },
    credentials: () => { throw new Error('The web app does not publish; the worker does.'); },
    notifier: { send: async () => false },
    rng: Math.random,
    newToken: randomUUID,
  });
}
