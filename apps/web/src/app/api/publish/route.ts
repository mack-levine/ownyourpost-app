import { randomUUID } from 'node:crypto';
import { after, NextResponse } from 'next/server';
import { runInline } from '@sentstamp/engine';
import { publisher } from '@/lib/publisher';
import { adminClient } from '@/lib/supabase/admin';
import { hasTokenKey } from '@/lib/token-box';

// Runs the publishing engine: checks posts coming up, posts the ones that are due to accounts Own Your Post
// posts to itself, and follows up on anything uncertain. Supabase's every-minute engine_wake() calls this
// when there is work and sends the runner secret, which only the database knows. One run at a time. The
// reply goes back at once and the work continues after it, because a run may wait up to a couple of
// minutes so a post goes out on its minute.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const BUDGET_MS = 230_000;        // stop starting new waits here; leaves room inside maxDuration
const FOLLOW_UPS_STOP_MS = 250_000;  // no new follow-up reply claimed after this; each send has its 120-second lease
// Longer than maxDuration: the host stops a run at 300 seconds, so a run can never outlive its lock and
// two runs can never hold the same single-use refresh token.
const LOCK_SECONDS = 310;

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (!hasTokenKey()) return NextResponse.json({ started: false, reason: 'token key not configured' }, { status: 503 });

  const holder = randomUUID();
  const { data: locked, error } = await db.rpc('engine_runner_lock', { p_holder: holder, p_ttl_seconds: LOCK_SECONDS });
  if (error) return NextResponse.json({ started: false, reason: 'lock failed' }, { status: 500 });
  if (locked !== true) return NextResponse.json({ started: false, reason: 'already running' });

  after(async () => {
    try {
      const { engine, queue, store, followUps } = publisher();
      // Follow-ups stop claiming well before the host's 300-second cutoff, so none is left claimed but unsent.
      const followUpsStopAt = (await store.now()) + FOLLOW_UPS_STOP_MS;
      const result = await runInline(engine, queue, {
        now: () => store.now(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        budgetMs: BUDGET_MS,
        maxNapMs: 30_000,
        onError: (e, job) => console.error(`publish job ${job.targetId}:`, e instanceof Error ? e.message : 'error'),
      });
      if (result.outcomes.length || result.leftForNextWake) console.warn('publish run', JSON.stringify(result));
      // Follow-up replies go after the posts, so a post due now never waits behind a reply.
      const replies = await followUps(followUpsStopAt).catch((e) => { console.error('follow-ups failed:', e instanceof Error ? e.message : 'error'); return 0; });
      if (replies) console.warn('follow-up replies', replies);
    } catch (e) {
      console.error('publish run failed:', e instanceof Error ? e.message : 'error');
    } finally {
      await db.rpc('engine_runner_unlock', { p_holder: holder });
    }
  });
  return NextResponse.json({ started: true }, { status: 202 });
}
