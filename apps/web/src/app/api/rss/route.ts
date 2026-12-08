import { NextResponse } from 'next/server';
import { checkFeed } from '@/lib/rss-check';
import { adminClient } from '@/lib/supabase/admin';

// Reads the RSS feeds that are due and turns new items into drafts (migration 0040). Only the database's own
// scheduler calls this: rss_wake() runs every 30 minutes and sends the runner secret. Feeds are read one at
// a time, at most 12 per call; the rest stay due for the next call.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  const { data: feeds, error } = await db.from('rss_feeds').select('id, url')
    .is('removed_at', null).lte('next_check_at', new Date().toISOString()).order('next_check_at').limit(12);
  if (error) return NextResponse.json({ error: 'could not list feeds' }, { status: 500 });
  let drafts = 0;
  let failed = 0;
  for (const feed of feeds ?? []) {
    const result = await checkFeed(feed);
    if (result.ok) drafts += result.drafts;
    else failed++;
  }
  return NextResponse.json({ feeds: feeds?.length ?? 0, drafts, failed });
}
