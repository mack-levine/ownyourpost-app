// True unless the session holds an ordinary web sign-in token. An access token Supabase Auth issued to an OAuth app
// (it carries client_id; migration 0046) is not one, and neither is a missing or unreadable token. An app
// token is only for /mcp. Supabase Auth would also accept it as a web sign-in, so the proxy and requireUser
// refuse a session that holds one: an app can never put its token in a cookie and use the web app as the person.
// Reads the payload only; callers use it on a token Supabase Auth has just accepted for this request.
export function notWebSignIn(accessToken: string | null | undefined): boolean {
  const body = accessToken?.split('.')[1];
  if (!body) return true;
  try {
    const json = atob(body.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((body.length + 3) % 4));
    const claims = JSON.parse(json) as { client_id?: unknown; role?: unknown };
    return (typeof claims.client_id === 'string' && claims.client_id !== '') || claims.role !== 'authenticated';
  } catch {
    return true;
  }
}
