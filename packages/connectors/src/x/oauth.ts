// X sign-in: OAuth 2.0 Authorization Code with PKCE, as a confidential client (the app's client ID and
// secret go in a Basic header). Rules: docs/platforms/x.md (re-read 2026-12-14). Access tokens last two hours;
// offline.access adds a refresh token, and each refresh hands back a new one that must be saved.
import { createHash } from 'node:crypto';
import type { Fetch } from '../bluesky/xrpc';
import { X_PREMIUM_MAX } from '../thread';

export const X_AUTHORIZE = 'https://x.com/i/oauth2/authorize';
export const X_TOKEN = 'https://api.x.com/2/oauth2/token';
export const X_API = 'https://api.x.com';
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'] as const;

export interface XApp { clientId: string; clientSecret: string }

export interface XTokens {
  userId: string;
  username: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
}

export class XAuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'XAuthError';
  }
}

/** S256 code challenge for a PKCE verifier (43 to 128 URL-safe characters). */
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier, 'ascii').digest('base64url');

export function xAuthorizeUrl(clientId: string, redirectUri: string, state: string, codeVerifier: string): string {
  const u = new URL(X_AUTHORIZE);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', X_SCOPES.join(' '));
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

interface TokenBody { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }

async function tokenCall(http: Fetch, app: XApp, fields: Record<string, string>): Promise<TokenBody> {
  const res = await http(X_TOKEN, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({})) as TokenBody;
  if (!res.ok || !body.access_token) {
    throw new XAuthError(res.status, body.error || `http_${res.status}`, (body.error_description || 'X did not return a token.').slice(0, 200));
  }
  return body;
}

function pack(tok: TokenBody, me: { userId: string; username: string }, keepRefresh: string, now: number): XTokens {
  const refresh = tok.refresh_token || keepRefresh;
  if (!refresh) throw new XAuthError(400, 'no_refresh_token', 'X gave no refresh token, so Own Your Post could not stay connected.');
  return {
    userId: me.userId,
    username: me.username,
    accessToken: tok.access_token!,
    refreshToken: refresh,
    expiresAt: now + (typeof tok.expires_in === 'number' && tok.expires_in > 0 ? tok.expires_in : 7200) * 1000,
    scope: tok.scope ?? '',
  };
}

/** The caption limit X's plan gives an account: every paid tier (Basic, Premium, Premium+) posts long; None keeps 280 (null). */
export const xPlanMax = (subscriptionType: string | null): number | null =>
  subscriptionType === 'Basic' || subscriptionType === 'Premium' || subscriptionType === 'PremiumPlus' ? X_PREMIUM_MAX : null;

/**
 * Exchanges the code X sent back (valid about 30 seconds) and asks X which account approved, and on which plan
 * (subscription_type comes on the same read, at no extra charge). The plan is not part of the saved tokens.
 */
export async function xSignIn(o: { app: XApp; redirectUri: string; code: string; codeVerifier: string; fetch?: Fetch; now?: () => number }): Promise<{ tokens: XTokens; subscriptionType: string | null }> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(http, o.app, {
    grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri, code_verifier: o.codeVerifier,
  });
  // Only the right to post is required. X's consent screen grants media upload for apps made after
  // 2026-12-01, but its token reply does not always list media.write, so a missing media.write must not
  // block the sign-in; a photo or video upload that X refuses later fails on its own post with X's reason.
  const granted = new Set((tok.scope ?? '').split(/\s+/));
  if (tok.scope && !granted.has('tweet.write')) {
    throw new XAuthError(403, 'scope_missing', `X did not grant the right to post (granted: ${tok.scope.slice(0, 200)}).`);
  }
  const res = await http(`${X_API}/2/users/me?user.fields=subscription_type`, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(30_000) });
  const body = await res.json().catch(() => ({})) as { data?: { id?: unknown; username?: unknown; subscription_type?: unknown } };
  const id = body.data?.id;
  const username = body.data?.username;
  if (!res.ok || typeof id !== 'string' || typeof username !== 'string') throw new XAuthError(res.status, 'profile', 'X did not say which account this is.');
  const sub = body.data?.subscription_type;
  return { tokens: pack(tok, { userId: id, username }, '', now), subscriptionType: typeof sub === 'string' ? sub : null };
}

/** Trades the saved refresh token for new tokens. The old refresh token stops working, so the result must be saved. */
export async function refreshXToken(t: XTokens, o: { app: XApp; fetch?: Fetch; now?: () => number }): Promise<XTokens> {
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(o.fetch ?? fetch, o.app, { grant_type: 'refresh_token', refresh_token: t.refreshToken });
  return pack(tok, { userId: t.userId, username: t.username }, t.refreshToken, now);
}

/** Renew when under ten minutes are left of the two-hour token. */
export const xNeedsRenewal = (t: XTokens, now: number) => t.expiresAt - now < 10 * 60_000;
