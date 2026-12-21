import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { notWebSignIn } from '@/lib/app-token';
import { isPublicPath } from '@/lib/public-paths';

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
  const isPublic = isPublicPath(pathname);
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
