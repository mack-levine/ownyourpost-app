// Google OAuth 2.0 for web server apps, for the YouTube Data API. Rules: docs/platforms/youtube.md (re-read
// 2026-12-14). access_type=offline gives a refresh token; prompt=consent asks again so one always comes back.
// Google lets the person untick scopes, so the granted list is checked.
import type { Fetch } from '../bluesky/xrpc';

export const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3';
// youtube.upload for videos.insert; youtube.readonly to see which channel signed in and how an upload is doing
// (channels.list and videos.list do not take youtube.upload).
export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
] as const;

export interface YouTubeTokens {
  channelId: string;
  handle: string;          // the channel's @handle without the @, lower case; '' when it has none
  title: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
}

export class YouTubeAuthError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'YouTubeAuthError';
  }
}

export function youtubeAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const u = new URL(GOOGLE_AUTHORIZE);
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', YOUTUBE_SCOPES.join(' '));
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  return u.toString();
}

interface TokenBody {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenCall(http: Fetch, fields: Record<string, string>): Promise<TokenBody> {
  const res = await http(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const body = await res.json().catch(() => ({})) as TokenBody;
  if (!res.ok || body.error || !body.access_token) {
    throw new YouTubeAuthError(body.error || `http_${res.status}`, body.error_description || 'Google did not return a token.');
  }
  return body;
}

export interface YouTubeSignIn {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  fetch?: Fetch;
  now?: () => number;
}

export async function youtubeSignIn(o: YouTubeSignIn): Promise<YouTubeTokens> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(http, {
    code: o.code,
    client_id: o.clientId,
    client_secret: o.clientSecret,
    redirect_uri: o.redirectUri,
    grant_type: 'authorization_code',
  });
  const granted = (tok.scope ?? '').split(' ');
  if (!YOUTUBE_SCOPES.every((s) => granted.includes(s))) {
    throw new YouTubeAuthError('scope_missing', 'Both YouTube permissions are needed: uploading videos and seeing the channel.');
  }
  if (!tok.refresh_token) throw new YouTubeAuthError('no_refresh_token', 'Google did not give Own Your Post a lasting sign-in.');
  const channel = await youtubeChannel(http, tok.access_token!);
  return {
    ...channel,
    accessToken: tok.access_token!,
    refreshToken: tok.refresh_token,
    expiresAt: now + seconds(tok.expires_in) * 1000,
    scope: tok.scope ?? '',
  };
}

/** A new access token. Google keeps the refresh token unless it sends a new one. */
export async function refreshYouTubeToken(t: YouTubeTokens, o: { clientId: string; clientSecret: string; fetch?: Fetch; now?: () => number }): Promise<YouTubeTokens> {
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(o.fetch ?? fetch, {
    client_id: o.clientId,
    client_secret: o.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: t.refreshToken,
  });
  return { ...t, accessToken: tok.access_token!, refreshToken: tok.refresh_token || t.refreshToken, expiresAt: now + seconds(tok.expires_in) * 1000, ...(tok.scope ? { scope: tok.scope } : {}) };
}

const seconds = (n: unknown) => (typeof n === 'number' && n > 0 ? n : 3600);

/** The channel of the signed-in Google account (channels.list mine=true, 1 unit). */
export async function youtubeChannel(http: Fetch, accessToken: string): Promise<{ channelId: string; handle: string; title: string }> {
  const res = await http(`${YOUTUBE_API}/channels?part=snippet&mine=true`, { headers: { authorization: `Bearer ${accessToken}` } });
  const body = await res.json().catch(() => ({})) as { items?: { id?: string; snippet?: { title?: string; customUrl?: string } }[]; error?: { errors?: { reason?: string }[] } };
  const ch = body.items?.[0];
  if (!res.ok || !ch?.id) {
    throw new YouTubeAuthError(res.ok ? 'no_channel' : body.error?.errors?.[0]?.reason || `http_${res.status}`, 'This Google account has no YouTube channel.');
  }
  return { channelId: ch.id, handle: (ch.snippet?.customUrl ?? '').replace(/^@/, '').toLowerCase(), title: ch.snippet?.title ?? '' };
}
