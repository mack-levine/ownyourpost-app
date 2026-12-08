// Mastodon sign-in (OAuth 2 code flow). Platform notes: docs/platforms/mastodon.md (2026-12-02). Own Your Post
// registers itself once on each server (POST /api/v1/apps) and the owner approves it on their own server's
// screen; Own Your Post never sees a password. The token has no documented end date and no refresh token.
import type { Fetch } from '../bluesky/xrpc';
import { mastodonApi } from './api';

// read:statuses: a followers-only post can only be read back with it.
export const MASTODON_SCOPES = 'write:statuses write:media read:accounts read:statuses';

/** What Own Your Post keeps for a connected Mastodon account (sealed at rest by the app). */
export interface MastodonTokens {
  /** "https://<server>" */
  instance: string;
  accountId: string;
  username: string;
  accessToken: string;
  obtainedAt: number;
}

export interface MastodonApp { clientId: string; clientSecret: string }

/** Registers Own Your Post on a server. Throws ApiError on refusal. */
export async function registerMastodonApp(o: { origin: string; redirectUri: string; website: string; clientName?: string; fetch?: Fetch }): Promise<MastodonApp> {
  const form = new URLSearchParams({ client_name: o.clientName ?? 'Own Your Post', redirect_uris: o.redirectUri, scopes: MASTODON_SCOPES, website: o.website });
  const { body } = await mastodonApi<{ client_id?: unknown; client_secret?: unknown }>(o.fetch ?? fetch, o.origin, '/api/v1/apps', { form });
  if (typeof body?.client_id !== 'string' || !body.client_id || typeof body.client_secret !== 'string' || !body.client_secret) {
    throw new Error('The Mastodon server answered the registration without a client');
  }
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

export function mastodonAuthorizeUrl(origin: string, clientId: string, redirectUri: string, state: string): string {
  const u = new URL('/oauth/authorize', origin);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', MASTODON_SCOPES);
  u.searchParams.set('state', state);
  return u.toString();
}

export interface MastodonSignIn {
  origin: string;
  app: MastodonApp;
  /** Must be the very address the sign-in started with. */
  redirectUri: string;
  code: string;
  fetch?: Fetch;
  now?: () => number;
}

/** Trades the code for a token and reads whose it is. Throws ApiError on refusal. */
export async function mastodonSignIn(o: MastodonSignIn): Promise<MastodonTokens> {
  const http = o.fetch ?? fetch;
  const form = new URLSearchParams({
    grant_type: 'authorization_code', code: o.code, client_id: o.app.clientId, client_secret: o.app.clientSecret,
    redirect_uri: o.redirectUri, scope: MASTODON_SCOPES,
  });
  const { body: tok } = await mastodonApi<{ access_token?: unknown }>(http, o.origin, '/oauth/token', { form });
  if (typeof tok?.access_token !== 'string' || !tok.access_token) throw new Error('The Mastodon server answered the sign-in without a token');
  const { body: me } = await mastodonApi<{ id?: unknown; username?: unknown }>(http, o.origin, '/api/v1/accounts/verify_credentials', { token: tok.access_token });
  if (typeof me?.id !== 'string' || typeof me.username !== 'string') throw new Error('The Mastodon server did not say whose account this is');
  return { instance: o.origin, accountId: me.id, username: me.username, accessToken: tok.access_token, obtainedAt: (o.now ?? Date.now)() };
}
