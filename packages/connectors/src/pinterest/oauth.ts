// Pinterest sign-in, OAuth 2.0 authorization code. Rules: docs/platforms/pinterest.md (re-read 2026-12-14).
// The app authenticates to the token endpoint with HTTP Basic (app ID and secret). Access tokens last 30 days;
// the refresh token is a continuous one, 60 days, and each refresh returns a new one.
import type { Fetch } from '../bluesky/xrpc';
import { PINTEREST_API, pinterestApi } from './api';

export const PINTEREST_AUTHORIZE = 'https://www.pinterest.com/oauth/';
export const PINTEREST_TOKEN = `${PINTEREST_API}/oauth/token`;
// POST /pins needs boards:read, boards:write, pins:read and pins:write (OpenAPI 5.32.0); user_accounts:read
// tells which account approved, so it can be matched to the account the owner linked.
export const PINTEREST_SCOPES = ['boards:read', 'boards:write', 'pins:read', 'pins:write', 'user_accounts:read'] as const;

export interface PinterestTokens {
  username: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshExpiresAt: number;
  scope: string;
}

export interface PinterestApp { appId: string; appSecret: string }

export class PinterestAuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 0) {
    super(message);
    this.name = 'PinterestAuthError';
  }
}

export function pinterestAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const u = new URL(PINTEREST_AUTHORIZE);
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', PINTEREST_SCOPES.join(','));
  u.searchParams.set('state', state);
  return u.toString();
}

interface TokenBody {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  scope?: string;
  code?: number;
  message?: string;
}

async function tokenCall(http: Fetch, app: PinterestApp, fields: Record<string, string>): Promise<TokenBody> {
  const res = await http(PINTEREST_TOKEN, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${app.appId}:${app.appSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: new URLSearchParams(fields).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json().catch(() => ({})) as TokenBody;
  if (!res.ok || !body.access_token) {
    throw new PinterestAuthError(body.code !== undefined ? String(body.code) : `http_${res.status}`, body.message || 'Pinterest did not return a token.', res.status);
  }
  return body;
}

function pack(tok: TokenBody, username: string, now: number): PinterestTokens {
  const sec = (n: unknown, fallback: number) => (typeof n === 'number' && n > 0 ? n : fallback);
  return {
    username,
    accessToken: tok.access_token!,
    refreshToken: tok.refresh_token!,
    expiresAt: now + sec(tok.expires_in, 2_592_000) * 1000,
    refreshExpiresAt: now + sec(tok.refresh_token_expires_in, 5_184_000) * 1000,
    scope: tok.scope ?? '',
  };
}

export interface PinterestSignIn extends PinterestApp { redirectUri: string; code: string; fetch?: Fetch; now?: () => number }

/** Trades the sign-in code for tokens and reads which account approved, and whether it is a business account. */
export async function pinterestSignIn(o: PinterestSignIn): Promise<{ tokens: PinterestTokens; business: boolean }> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(http, o, { grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri });
  if (!tok.refresh_token) throw new PinterestAuthError('no_refresh_token', 'Pinterest did not return a refresh token.');
  let me: { username?: unknown; account_type?: unknown } | undefined;
  try {
    me = (await pinterestApi<{ username?: unknown; account_type?: unknown }>(http, '/user_account', { token: tok.access_token! })).body;
  } catch {
    throw new PinterestAuthError('profile', 'Pinterest did not say which account this is.');
  }
  if (typeof me?.username !== 'string' || !me.username) throw new PinterestAuthError('profile', 'Pinterest did not say which account this is.');
  return { tokens: pack(tok, me.username, now), business: me.account_type === 'BUSINESS' };
}

/** A fresh access token and a fresh 60-day refresh token. */
export async function refreshPinterestToken(t: PinterestTokens, o: PinterestApp & { fetch?: Fetch; now?: () => number }): Promise<PinterestTokens> {
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(o.fetch ?? fetch, o, { grant_type: 'refresh_token', refresh_token: t.refreshToken });
  // An answer without a new refresh token leaves the old one, and its end date, in place.
  if (!tok.refresh_token) return { ...pack({ ...tok, refresh_token: t.refreshToken }, t.username, now), refreshExpiresAt: t.refreshExpiresAt };
  return pack(tok, t.username, now);
}

/** Renew once the access token is more than 5 days old, so any run inside the 60 days keeps both tokens alive. */
export const pinterestNeedsRenewal = (t: PinterestTokens, now: number) => t.expiresAt - now < 25 * 86_400_000;
