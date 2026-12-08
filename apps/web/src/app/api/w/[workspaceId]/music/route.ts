import { NextResponse, type NextRequest } from 'next/server';
import { guardMediaUpload, jsonError } from '@/lib/media-server';
import { searchUrl, toTracks } from '@/lib/music';

// Music search for the composer. Anyone who may upload to the business may search; nothing is stored.
// Openverse's anonymous limits (100 a minute, 1,000 a day, from its headers on 2026-12-04) are shared
// by every Own Your Post user, so the browser keeps each answer for an hour.
export async function GET(req: NextRequest, ctx: RouteContext<'/api/w/[workspaceId]/music'>) {
  const { workspaceId } = await ctx.params;
  const access = await guardMediaUpload(workspaceId);
  if (access instanceof NextResponse) return access;

  const url = searchUrl(req.nextUrl.searchParams.get('q') ?? '');
  if (!url) return NextResponse.json({ tracks: [] });
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'OwnYourPost/1.0 (music search)' },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    return jsonError(502, 'The music search did not answer. Try again in a moment.');
  }
  if (res.status === 429) return jsonError(429, 'The music search is busy. Try again in a minute.');
  if (!res.ok) return jsonError(502, 'The music search did not answer. Try again in a moment.');
  const body = await res.json().catch(() => null);
  return NextResponse.json({ tracks: toTracks(body) }, { headers: { 'cache-control': 'private, max-age=3600' } });
}
