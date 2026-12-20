import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { notWebSignIn } from '@/lib/app-token';

// /api/notify, /api/publish, /api/results and /api/rss are called by Supabase's scheduler and each check the scheduler's own secret itself.
// /api/connect/<threads, instagram, facebook>/removed are called by Meta and check Meta's signature themselves.
// /api/desk/media is called by the daily desk on the owner's PC and checks the desk's key itself.
// /api/feed/schedule is the read-only schedule feed for outside helpers and checks its own key.
// /api/mcp/studio is for agents and checks its own bearer token (lib/studio-mcp.ts).
// /mcp is the posting MCP server for agents and checks the public API key on every message (lib/posts-mcp.ts).
// /api/v1/ is the public API and checks its own key (lib/api-v1.ts, migration 0042).
// /api/webhooks/deliver is called by Supabase's scheduler and checks the runner secret itself.
// /api/webhooks/instagram-replies is called by Meta and checks Meta's signature; /api/replies/worker checks its own key.
//   Both answer 404 unless REPLIES_NATIVE=on (docs/platforms/instagram-replies.md).
// /.well-known/ holds files that other services read without signing in (OAuth discovery, MCP registry proof).
// Icons, fonts and the manifest are fetched by the browser without the session.
const PUBLIC_PATHS = ['/login', '/waitlist', '/auth/', '/privacy', '/terms', '/api/notify', '/api/publish', '/api/results', '/api/rss', '/api/connect/threads/removed', '/api/connect/instagram/removed', '/api/connect/facebook/removed', '/api/desk/media', '/api/desk/video', '/api/feed/schedule', '/api/mcp/studio', '/api/v1/', '/api/webhooks/deliver', '/api/webhooks/instagram-replies', '/api/replies/worker', '/api/media/tiktok', '/sw.js', '/manifest.webmanifest', '/icon', '/fonts/', '/.well-known/'];
// Exact match only. startsWith('/') would make the whole site public.
// /llms.txt is the guide for agents (public/llms.txt). /og.png is the share picture that X, LinkedIn and others fetch.
const PUBLIC_EXACT = new Set(['/', '/mcp', '/logo.svg', '/llms.txt', '/og.png']);

// Refreshes the session cookie and sends signed-out visitors to /login.
// An optimistic check only: every page and action re-checks on the server.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  // Practice mode (next dev with SENTSTAMP_FIXTURES=1): made-up data, no sign-in. Never true in production.
  if (process.env.NODE_ENV === 'development' && process.env.SENTSTAMP_FIXTURES === '1') return response;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (toSet) => {
        for (const c of toSet) request.cookies.set(c.name, c.value);
        response = NextResponse.next({ request });
        for (const c of toSet) response.cookies.set(c.name, c.value, c.options);
      },
    },
  });
  const { data: got } = await supabase.auth.getUser();
  // A token issued to an OAuth app is for /mcp only, never a web sign-in (lib/app-token.ts).
  const appToken = got.user ? notWebSignIn((await supabase.auth.getSession()).data.session?.access_token) : false;
  const data = { user: appToken ? null : got.user };
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_EXACT.has(pathname) || PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  if (!data.user && !isPublic) {
    const to = request.nextUrl.clone();
    to.pathname = '/login';
    to.search = '';
    // Remember where they were headed (an alert opens a post directly), so sign-in can take them there.
    if (request.method === 'GET' && pathname !== '/' && !pathname.startsWith('/api/')) to.searchParams.set('next', pathname + search);
    return NextResponse.redirect(to);
  }
  // Already signed in: the sign-in page has nothing to offer.
  if (data.user && pathname === '/login' && request.method === 'GET') {
    const to = request.nextUrl.clone();
    to.pathname = '/';
    to.search = '';
    return NextResponse.redirect(to);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/health).*)'],
};
