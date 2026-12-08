import 'server-only';
import { createClient } from '@supabase/supabase-js';
import type { VerifyToken } from '@/lib/api-v1';
import { publicEnv } from '@/lib/env';

/** The audience the token hook (migration 0046, oauth_app_token_hook) gives every token issued to an OAuth app. */
export const MCP_AUDIENCE = 'https://ownyourpost.io/mcp';

const decodes = (part: string) => {
  try { return typeof JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) === 'object'; } catch { return false; }
};

// Checks an OAuth access token that Supabase Auth's OAuth 2.1 server issued to an app (Claude, ChatGPT and the
// like) for one person. getClaims checks the signature, against the published keys or with Supabase Auth itself,
// so the claims it returns can be trusted. Only a token issued to an OAuth app, and reshaped by the token hook,
// passes: it carries client_id, the 'anon' role and this server's audience. A person's own web session has none
// of those and is refused, so a browser session can never drive /mcp.
export const verifyOAuthToken: VerifyToken = async (token) => {
  const [head, body] = token.split('.');
  if (!head || !body || !decodes(head) || !decodes(body)) return null;
  const env = publicEnv();
  const auth = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }).auth;
  try {
    const { data, error } = await auth.getClaims(token);
    // A 4xx is a bad, expired or revoked token. Anything else (no answer, 5xx) means the check could not be made.
    if (error) { const s = error.status ?? 0; return s >= 400 && s < 500 ? null : 'unavailable'; }
    const claims = data?.claims as { sub?: unknown; client_id?: unknown; role?: unknown; aud?: unknown; exp?: unknown } | undefined;
    if (!claims || typeof claims.sub !== 'string' || typeof claims.client_id !== 'string' || !claims.client_id) return null;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.role !== 'anon' || !aud.includes(MCP_AUDIENCE)) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) return null;
    return { userId: claims.sub, clientId: claims.client_id };
  } catch {
    return 'unavailable';
  }
};

/** The address of Supabase Auth, the server that signs people in for apps. */
export const authorizationServer = () => `${publicEnv().NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`;
