import { randomUUID } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { readResults, supabaseResultsStore } from '@sentstamp/engine';
import { liveConnectors } from '@/lib/publisher';
import { adminClient } from '@/lib/supabase/admin';
import { hasTokenKey } from '@/lib/token-box';

// Reads post numbers from Instagram, Facebook Pages, Threads, Bluesky, Mastodon, YouTube and Pinterest for posts Own Your Post sent itself, on the
// schedule in migration 0039 (1 h, 6 h, 24 h, 72 h, 7 days, 30 days, then weekly to 90 days). Only reads: no
// post, reply or like is ever sent from here. The database's 15-minute results_wake() calls this with the
// runner secret when a read is due. One run at a time, with a lock apart from the publishing run's, so
// reading numbers never holds a post up.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const BUDGET_MS = 180_000;
const LOCK_SECONDS = 310;
/** Posts read per run; the rest are picked up 15 minutes later. */
const PER_RUN = 200;

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (!hasTokenKey()) return NextResponse.json({ started: false, reason: 'token key not configured' }, { status: 503 });

  const holder = randomUUID();
  const { data: locked, error } = await db.rpc('results_runner_lock', { p_holder: holder, p_ttl_seconds: LOCK_SECONDS });
  if (error) return NextResponse.json({ started: false, reason: 'lock failed' }, { status: 500 });
  if (locked !== true) return NextResponse.json({ started: false, reason: 'already running' });

  after(async () => {
    try {
      const summary = await readResults({
        store: supabaseResultsStore((fn, args) => db.rpc(fn, args) as unknown as Promise<{ data: unknown; error: { code?: string; message?: string } | null }>),
        connector: liveConnectors(db),
        budgetMs: BUDGET_MS,
        limit: PER_RUN,
        onError: (e, where) => console.error(`results ${where}:`, e instanceof Error ? e.message : 'error'),
      });
      console.warn('results run', JSON.stringify(summary));
    } catch (e) {
      console.error('results run failed:', e instanceof Error ? e.message : 'error');
    } finally {
      await db.rpc('results_runner_unlock', { p_holder: holder });
    }
  });
  return NextResponse.json({ started: true }, { status: 202 });
}
