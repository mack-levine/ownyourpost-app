import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { feedText, feedWindow, toFeedPost, type FeedRow } from '@/lib/feed';
import { adminClient } from '@/lib/supabase/admin';

// The read-only schedule feed for helpers outside Own Your Post (migration 0016, docs/feed.md).
// GET with the key as a bearer token, or as ?key= for helpers that can only open a link.
// ?days= (ahead, default 14, up to 60), ?past= (back, default 2, up to 14), ?format=text for plain lines.
export const dynamic = 'force-dynamic';

const HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: HEADERS });

export async function GET(request: Request) {
  const url = new URL(request.url);
  const key = /^Bearer (\S{32,200})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    ?? (/^\S{32,200}$/.test(url.searchParams.get('key') ?? '') ? url.searchParams.get('key')! : undefined);
  if (!key) return fail(401, 'not allowed');
  const window = feedWindow(url.searchParams, new Date());
  if (!window) return fail(400, 'days must be 0 to 60 and past 0 to 14, not both 0.');

  const { data, error } = await adminClient().rpc('feed_schedule', {
    p_key_hash: createHash('sha256').update(key).digest('hex'),
    p_from: window.from.toISOString(),
    p_to: window.to.toISOString(),
  });
  if (error) return fail(500, 'could not read the schedule');
  if (!data) return fail(401, 'not allowed');

  const feed = data as { posts?: FeedRow[]; truncated?: boolean };
  const posts = (feed.posts ?? []).map(toFeedPost);
  const truncated = feed.truncated === true;
  if (url.searchParams.get('format') === 'text') {
    return new NextResponse(feedText(posts, window.from, window.to, truncated), {
      headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  return NextResponse.json({ from: window.from.toISOString(), to: window.to.toISOString(), readOnly: true, truncated, posts }, { headers: HEADERS });
}
