// Threads sign-in (OAuth code flow) and token upkeep. Platform notes: docs/platforms/threads.md (2026-11-10).
// The owner approves on Threads' own screen; Own Your Post never sees a password. What comes back is a
// 60-day token that can be renewed for another 60 days once it is a day old.
import type { Fetch } from '../bluesky/xrpc';
import { graph, THREADS_GRAPH, THREADS_VERSION } from './graph';

export const THREADS_AUTHORIZE = 'https://threads.com/oauth/authorize';
/** Posting, replying under its own posts (follow-up replies), and reading each post's numbers (insights). */
export const THREADS_SCOPES = ['threads_basic', 'threads_content_publish', 'threads_manage_replies', 'threads_manage_insights'] as const;

const DAY_MS = 86_400_000;
/** Renew when less than this is left. Tokens last 60 days, so an account that posts monthly stays connected. */
export const THREADS_RENEW_BELOW_MS = 45 * DAY_MS;

/** What Own Your Post keeps for a connected Threads account (encrypted at rest by the app). */
export interface ThreadsTokens {
  userId: string;
  username: string;
  accessToken: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  obtainedAt: number;
}

export function threadsAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const u = new URL(THREADS_AUTHORIZE);
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', THREADS_SCOPES.join(','));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  return u.toString();
}

export interface ThreadsSignIn {
  appId: string;
  appSecret: string;
  /** Must be the very address the sign-in started with. */
  redirectUri: string;
  code: string;
  fetch?: Fetch;
  now?: () => number;
}

/** Trades the one-hour code for a 60-day token and reads whose account it is. Throws GraphError on refusal. */
export async function threadsSignIn(o: ThreadsSignIn): Promise<ThreadsTokens> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  // The token answer also carries user_id, but as a JSON number too large to read exactly; /me gives it as text.
  const short = await graph<{ access_token: string }>(http, THREADS_GRAPH, '/oauth/access_token', {
    method: 'POST',
    params: { client_id: o.appId, client_secret: o.appSecret, grant_type: 'authorization_code', redirect_uri: o.redirectUri, code: o.code.replace(/#_$/, '') },
  });
  const long = await graph<{ access_token: string; expires_in: number }>(http, THREADS_GRAPH, '/access_token', {
    params: { grant_type: 'th_exchange_token', client_secret: o.appSecret }, token: short.access_token,
  });
  const me = await graph<{ id: string; username: string }>(http, THREADS_GRAPH, `/${THREADS_VERSION}/me`, {
    params: { fields: 'id,username' }, token: long.access_token,
  });
  if (typeof long.access_token !== 'string' || !long.access_token || typeof me.id !== 'string' || typeof me.username !== 'string') {
    throw new Error('Threads sign-in answered without a token or an account');
  }
  return { userId: me.id, username: me.username, accessToken: long.access_token, expiresAt: now + lifetimeMs(long.expires_in), obtainedAt: now };
}

/** True when the token is old enough to renew (a day), still valid, and into its last stretch. */
export function threadsNeedsRenewal(t: ThreadsTokens, now: number): boolean {
  return now - t.obtainedAt >= DAY_MS && t.expiresAt > now && t.expiresAt - now < THREADS_RENEW_BELOW_MS;
}

export async function renewThreadsToken(t: ThreadsTokens, o: { fetch?: Fetch; now?: () => number } = {}): Promise<ThreadsTokens> {
  const now = (o.now ?? Date.now)();
  const out = await graph<{ access_token: string; expires_in: number }>(o.fetch ?? fetch, THREADS_GRAPH, '/refresh_access_token', {
    params: { grant_type: 'th_refresh_token' }, token: t.accessToken,
  });
  if (typeof out.access_token !== 'string' || !out.access_token) throw new Error('Threads renewal answered without a token');
  return { ...t, accessToken: out.access_token, expiresAt: now + lifetimeMs(out.expires_in), obtainedAt: now };
}

const lifetimeMs = (expiresIn: unknown) => (typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn : 60 * 86_400) * 1000;
