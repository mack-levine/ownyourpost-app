// TikTok Login Kit for the Content Posting API. Token rules: docs/platforms/tiktok.md (2026-10-29),
// still the ones the photo guide linked on 2026-11-29. Web apps send the client secret; PKCE is
// required for mobile and desktop apps, not for this server flow.
import type { Fetch } from '../bluesky/xrpc';

export const TIKTOK_AUTHORIZE = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_TOKEN = 'https://open.tiktokapis.com/v2/oauth/token/';
export const TIKTOK_SCOPES = ['user.info.basic', 'user.info.profile', 'video.publish', 'video.upload'] as const;

export interface TikTokTokens {
  openId: string;
  username: string;
  displayName: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  refreshExpiresAt: number;
  scope: string;
}

export function tiktokAuthorizeUrl(clientKey: string, redirectUri: string, state: string): string {
  const u = new URL(TIKTOK_AUTHORIZE);
  u.searchParams.set('client_key', clientKey);
  u.searchParams.set('scope', TIKTOK_SCOPES.join(','));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}

interface TokenBody {
  access_token?: string;
  refresh_token?: string;
  open_id?: string;
  expires_in?: number;
  refresh_expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export class TikTokAuthError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TikTokAuthError';
  }
}

async function tokenCall(http: Fetch, fields: Record<string, string>): Promise<TokenBody> {
  const res = await http(TIKTOK_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  const body = await res.json().catch(() => ({})) as TokenBody;
  if (!res.ok || body.error || !body.access_token) {
    throw new TikTokAuthError(body.error || `http_${res.status}`, body.error_description || 'TikTok did not return a token.');
  }
  return body;
}

export interface TikTokSignIn {
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  fetch?: Fetch;
  now?: () => number;
}

export async function tiktokSignIn(o: TikTokSignIn): Promise<TikTokTokens> {
  const http = o.fetch ?? fetch;
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(http, {
    client_key: o.clientKey,
    client_secret: o.clientSecret,
    code: o.code,
    grant_type: 'authorization_code',
    redirect_uri: o.redirectUri,
  });
  const me = await tiktokProfile(http, tok.access_token!);
  return pack(tok, me, now);
}

export async function refreshTikTokToken(t: TikTokTokens, o: { clientKey: string; clientSecret: string; fetch?: Fetch; now?: () => number }): Promise<TikTokTokens> {
  const now = (o.now ?? Date.now)();
  const tok = await tokenCall(o.fetch ?? fetch, {
    client_key: o.clientKey,
    client_secret: o.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: t.refreshToken,
  });
  return pack(tok, { openId: tok.open_id || t.openId, username: t.username, displayName: t.displayName }, now);
}

function pack(tok: TokenBody, me: { openId: string; username: string; displayName: string }, now: number): TikTokTokens {
  const access = tok.access_token ?? '';
  const refresh = tok.refresh_token ?? '';
  if (!access || !refresh || !me.openId) throw new TikTokAuthError('incomplete', 'TikTok sign-in answered without a token or an account.');
  const sec = (n: unknown, fallback: number) => (typeof n === 'number' && n > 0 ? n : fallback);
  return {
    openId: me.openId,
    username: me.username,
    displayName: me.displayName,
    accessToken: access,
    refreshToken: refresh,
    expiresAt: now + sec(tok.expires_in, 86_400) * 1000,
    refreshExpiresAt: now + sec(tok.refresh_expires_in, 31_536_000) * 1000,
    scope: tok.scope ?? '',
  };
}

export async function tiktokProfile(http: Fetch, accessToken: string): Promise<{ openId: string; username: string; displayName: string }> {
  const u = new URL('https://open.tiktokapis.com/v2/user/info/');
  u.searchParams.set('fields', 'open_id,display_name,username');
  const res = await http(u.toString(), { headers: { authorization: `Bearer ${accessToken}` } });
  const body = await res.json().catch(() => ({})) as { data?: { user?: { open_id?: string; username?: string; display_name?: string } }; error?: { code?: string } };
  const user = body.data?.user;
  if (!res.ok || !user?.open_id) throw new TikTokAuthError(body.error?.code || 'profile', 'TikTok did not say which account this is.');
  return { openId: user.open_id, username: user.username || '', displayName: user.display_name || user.username || '' };
}

export interface CreatorInfo {
  nickname: string;
  username: string;
  privacyOptions: string[];
  commentDisabled: boolean;
  maxVideoPostDurationSec: number | null;
}

export async function queryCreatorInfo(http: Fetch, accessToken: string): Promise<CreatorInfo> {
  const res = await http('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json; charset=UTF-8' },
  });
  const body = await res.json().catch(() => ({})) as {
    data?: { creator_nickname?: string; creator_username?: string; privacy_level_options?: string[]; comment_disabled?: boolean; max_video_post_duration_sec?: number };
    error?: { code?: string; message?: string };
  };
  if (!res.ok || body.error?.code && body.error.code !== 'ok') {
    throw new TikTokAuthError(body.error?.code || `http_${res.status}`, body.error?.message || 'TikTok did not return creator info.');
  }
  return {
    nickname: body.data?.creator_nickname || body.data?.creator_username || '',
    username: body.data?.creator_username || '',
    privacyOptions: body.data?.privacy_level_options ?? [],
    commentDisabled: body.data?.comment_disabled === true,
    maxVideoPostDurationSec: typeof body.data?.max_video_post_duration_sec === 'number' ? body.data.max_video_post_duration_sec : null,
  };
}
