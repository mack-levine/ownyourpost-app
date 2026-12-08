import 'server-only';
import { authorizationServer } from '@/lib/oauth-token';
import { publicEnv } from '@/lib/env';

// The protected resource metadata (RFC 9728) for /mcp: tells an app that /mcp signs people in through
// Supabase Auth. Served only while Supabase Auth's OAuth 2.1 server is switched on for the project, so an app
// is never sent to a sign-in that does not exist; until then the answer is 404 and only pasted keys work.
export async function protectedResourceMetadata(requestUrl: string, resourcePath: string): Promise<Response> {
  const headers = { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' };
  const base = publicEnv().NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, '');
  const on = await fetch(`${base}/.well-known/oauth-authorization-server/auth/v1`, { cache: 'no-store', signal: AbortSignal.timeout(4000) })
    .then((r) => r.ok)
    .catch(() => false);
  if (!on) return Response.json({ error: 'not_found' }, { status: 404, headers: { 'cache-control': 'no-store' } });
  const origin = new URL(requestUrl).origin;
  return Response.json({
    resource: `${origin}${resourcePath}`,
    authorization_servers: [authorizationServer()],
    bearer_methods_supported: ['header'],
    resource_name: 'Own Your Post',
  }, { headers });
}
