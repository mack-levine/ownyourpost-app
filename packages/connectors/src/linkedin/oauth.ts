// LinkedIn sign-in for a member's own profile: OAuth 2.0 authorization code (3-legged), as a confidential client.
// Products the LinkedIn app needs, both self-serve on the Developer Portal's Products tab:
//   - "Share on LinkedIn" gives w_member_social (post as the member).
//   - "Sign In with LinkedIn using OpenID Connect" gives openid and profile, so /v2/userinfo says who signed in.
// Platform notes: docs/platforms/linkedin.md (re-read 2026-12-16).
// Access tokens last 60 days. LinkedIn gives refresh tokens only to approved Marketing partners, so the owner
// connects again before the 60 days are up; the account's token end date drives the usual "expiring" alert.
import type { Fetch } from '../bluesky/xrpc';

export const LINKEDIN_AUTHORIZE = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN = 'https://www.linkedin.com/oauth/v2/accessToken';
export const LINKEDIN_API = 'https://api.linkedin.com';
export const LINKEDIN_SCOPES = ['openid', 'profile', 'w_member_social'] as const;

export interface LinkedInApp { clientId: string; clientSecret: string }

export interface LinkedInTokens {
  /** The member's id: the post author is urn:li:person:{personId}. */
  personId: string;
  /** The member's name as LinkedIn shows it, for the owner to recognise. */
  name: string;
  accessToken: string;
  expiresAt: number;
  scope: string;
}

export class LinkedInAuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'LinkedInAuthError';
  }
}

export function linkedinAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const u = new URL(LINKEDIN_AUTHORIZE);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  u.searchParams.set('scope', LINKEDIN_SCOPES.join(' '));
  return u.toString();
}

interface TokenBody { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }

/** Default when LinkedIn does not say: its documented 60 days. */
const SIXTY_DAYS_S = 60 * 24 * 60 * 60;

/**
 * Exchanges the code LinkedIn sent back (valid 30 minutes) and asks LinkedIn who signed in.
 * The client secret goes in the form body, as LinkedIn's authorization code guide shows.
 */
export async function linkedinSignIn(o: { app: LinkedInApp; redirectUri: string; code: string; fetch?: Fetch; now?: () => number }): Promise<LinkedInTokens> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  const res = await http(LINKEDIN_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri,
      client_id: o.app.clientId, client_secret: o.app.clientSecret,
    }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const tok = await res.json().catch(() => ({})) as TokenBody;
  if (!res.ok || !tok.access_token) {
    throw new LinkedInAuthError(res.status, tok.error || `http_${res.status}`, (tok.error_description || 'LinkedIn did not return a token.').slice(0, 200));
  }
  // LinkedIn lists the granted scopes, comma or space separated. Posting is the one that matters.
  const granted = new Set((tok.scope ?? '').split(/[\s,]+/).filter(Boolean));
  if (tok.scope && !granted.has('w_member_social')) {
    throw new LinkedInAuthError(403, 'scope_missing', `LinkedIn did not grant the right to post (granted: ${tok.scope.slice(0, 200)}). Add the "Share on LinkedIn" product to the LinkedIn app.`);
  }
  const me = await http(`${LINKEDIN_API}/v2/userinfo`, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(30_000) });
  const body = await me.json().catch(() => ({})) as { sub?: unknown; name?: unknown; given_name?: unknown; family_name?: unknown };
  const sub = body.sub;
  if (!me.ok || typeof sub !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(sub)) {
    throw new LinkedInAuthError(me.status, 'profile', 'LinkedIn did not say which member this is. Add the "Sign In with LinkedIn using OpenID Connect" product to the LinkedIn app.');
  }
  const name = typeof body.name === 'string' && body.name.trim()
    ? body.name.trim()
    : [body.given_name, body.family_name].filter((v): v is string => typeof v === 'string' && !!v.trim()).join(' ');
  const life = typeof tok.expires_in === 'number' && tok.expires_in > 0 ? tok.expires_in : SIXTY_DAYS_S;
  return { personId: sub, name: name.slice(0, 200), accessToken: tok.access_token, expiresAt: now + life * 1000, scope: tok.scope ?? '' };
}
