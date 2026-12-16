'use server';

import {
  facebookAuthorizeUrl, instagramAuthorizeUrl, linkedinAuthorizeUrl, loginWithAppPassword, mastodonAuthorizeUrl, parseMastodonHandle, pinterestAuthorizeUrl, threadsAuthorizeUrl, tiktokAuthorizeUrl,
  X_PREMIUM_MAX, xAuthorizeUrl, XrpcError, youtubeAuthorizeUrl, type AppPasswordTokens,
} from '@sentstamp/connectors';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { newNonce, pkceVerifier, sealState, STATE_COOKIE, STATE_TTL_MS } from '@/lib/oauth-state';
import { linkedinApp } from '@/lib/linkedin-connect';
import { xApp, xMonthlyCap } from '@/lib/x-connect';
import { appOrigin, callbackUrl, metaProviderFor, platformApp, type MetaProvider } from '@/lib/platform-apps';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';
import { requireWorkspaceAction } from '@/lib/auth';
import { mastodonAppFor, mastodonTrouble, PASTED_PLATFORMS, pastedGiven, pastedLooksWrong, pastedTokens, saveConnection } from '@/lib/free-connect';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { adminClient } from '@/lib/supabase/admin';

// A Bluesky app password, made under Settings > Privacy and security > App passwords: four groups of four.
// Anything else is refused, so nobody types their main Bluesky password here.
const APP_PASSWORD = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/i;

/**
 * Signs in to Bluesky once with an app password and keeps only the session tokens Bluesky returns,
 * encrypted (lib/token-box.ts). The app password itself is never stored. Returns the notice to show:
 * 'connected', or the reason it did not happen.
 */
async function signInToBluesky(userId: string, workspaceId: string, accountId: string, handle: string, password: string): Promise<string> {
  if (!hasTokenKey()) return 'not_ready';
  let tokens: AppPasswordTokens;
  try {
    tokens = await loginWithAppPassword(handle, password);
  } catch (e) {
    const status = e instanceof XrpcError ? e.status : 0;
    return status === 401 || status === 400 ? 'bad_password' : status === 429 ? 'slow_down' : status === 403 ? 'account_inactive' : 'bluesky_down';
  }
  if (tokens.handle.toLowerCase() !== handle.toLowerCase()) return 'wrong_account';

  const { error } = await adminClient().rpc('connect_account', {
    p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), accountId),
  });
  if (error) return /owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed';
  // Marks the account healthy and puts back any posts that were held while it was disconnected.
  await webEngine().reconnected(accountId, { kind: 'user', id: userId });
  return 'connected';
}

// Links an account to a business from a platform tile: the platform and its handle, nothing more. The
// account starts as one its owner posts to, with a reminder at post time. For Bluesky an app password, and
// for Telegram, Discord and Slack what the owner made there, may come along in the same form; then Own Your Post
// is also switched on to post there by itself. If that part fails, the account stays linked and the notice
// says why posting by itself is not on.
export async function linkAccount(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const platform = String(form.get('platform') ?? '');
  const to = (notice: string, why?: string): never => redirect(linkReturn(form.get('back'), workspaceId, notice, { platform, why }));
  if (!(platform in PLATFORM_LABELS)) to('failed');
  const password = platform === 'bluesky' ? String(form.get('app_password') ?? '').trim() : '';
  if (password && !APP_PASSWORD.test(password)) to('not_app_password'); // before anything is added
  const pasted = PASTED_PLATFORMS.has(platform) && pastedGiven(platform, form);
  if (pasted) { const wrong = pastedLooksWrong(platform, form); if (wrong) to(wrong); }

  const db = adminClient();
  const { data: accountId, error } = await db.rpc('add_assisted_account', {
    p_actor: userId, p_workspace_id: workspaceId, p_platform: platform, p_handle: String(form.get('handle') ?? ''),
  });
  if (error || typeof accountId !== 'string') {
    const m = error?.message ?? '';
    to(/bad_handle/.test(m) ? 'bad_handle' : /platform_blocked/.test(m) ? 'platform_blocked' : /owner_only/.test(m) ? 'owner_only' : /exists/.test(m) ? 'exists' : 'failed');
  }
  if (!password && !pasted) to('added');

  // The handle as it was saved (lower case, no @), which is what Bluesky's answer is compared with.
  const { data: account } = await db.from('social_accounts').select('handle').eq('id', accountId as string).maybeSingle();
  if (pasted) {
    if (!hasTokenKey()) to('added_not_auto', 'not_ready');
    const got = await pastedTokens(platform, String(account?.handle ?? ''), form);
    const result = 'tokens' in got ? await saveConnection(userId, workspaceId, accountId as string, got.tokens) : got.notice;
    if (result === 'connected') to('connected');
    to('added_not_auto', result);
  }
  const result = await signInToBluesky(userId, workspaceId, accountId as string, String(account?.handle ?? ''), password);
  if (result === 'connected') to('connected');
  to('added_not_auto', result);
}

// Lets Own Your Post publish to a Bluesky account that is already linked.
export async function connectBluesky(workspaceId: string, accountId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform, handle')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'bluesky') back('failed');
  const password = String(form.get('app_password') ?? '').trim();
  if (!APP_PASSWORD.test(password)) back('not_app_password');
  back(await signInToBluesky(userId, workspaceId, accountId, String(account!.handle), password));
}

// Lets Own Your Post publish to a Telegram channel, Discord channel or Slack channel that is already linked, with what
// The owner made there: checked with the platform first, then sealed and kept.
export async function connectPasted(workspaceId: string, accountId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform, handle')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || !PASTED_PLATFORMS.has(String(account.platform))) back('failed');
  if (!hasTokenKey()) back('not_ready');
  const got = await pastedTokens(String(account!.platform), String(account!.handle), form);
  back('tokens' in got ? await saveConnection(userId, workspaceId, accountId, got.tokens) : got.notice);
}

// Starts Mastodon sign-in on the owner's own server, the one in the account's handle. Own Your Post registers
// itself there the first time; the owner approves on that server's screen, which sends them back to
// /api/connect/mastodon/callback.
export async function connectMastodon(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform, handle')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'mastodon') return back('failed');
  const server = parseMastodonHandle(String(account.handle));
  if (!server) return back('mastodon_bad_handle');
  if (!hasTokenKey()) back('not_ready');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=mastodon_use_main_address`);
  const redirectUri = callbackUrl(origin, 'mastodon');
  let clientId: string;
  try {
    clientId = (await mastodonAppFor(server.origin, redirectUri, origin)).clientId;
  } catch (e) {
    return back(mastodonTrouble(e));
  }

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), { provider: 'mastodon', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS, ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}) });
  redirect(mastodonAuthorizeUrl(server.origin, clientId, redirectUri, state));
}

// Instagram's sign-in names the Login for Business configuration (Unified login); the others list permissions.
const AUTHORIZE: Record<MetaProvider, (app: { appId: string; configId: string }, redirectUri: string, state: string) => string> = {
  threads: (a, r, s) => threadsAuthorizeUrl(a.appId, r, s),
  instagram: (a, r, s) => instagramAuthorizeUrl(a.appId, r, s, a.configId),
  facebook: (a, r, s) => facebookAuthorizeUrl(a.appId, r, s),
};

// Lets Own Your Post publish to a Threads, Instagram or Facebook account itself. This only starts the sign-in: the
// owner approves on the platform's own screen, which sends them back to /api/connect/<provider>/callback,
// and that finishes it.
export async function connectMeta(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  const provider = account ? metaProviderFor(account.platform) : null;
  if (!provider) return back('failed');
  if (!hasTokenKey()) back('not_ready');
  const app = await platformApp(provider);
  if (!app || (provider === 'instagram' && !app.configId)) return back(`${provider}_not_set_up`);

  // The platform returns to one fixed address. The cookie that proves the return is for this browser only
  // goes back to the address it was set on, so the sign-in has to start from that address too.
  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=${provider}_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), { provider, workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS, ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}) });
  redirect(AUTHORIZE[provider]({ appId: app.appId, configId: app.configId ?? '' }, callbackUrl(origin, provider), state));
}

/** Starts TikTok sign-in. The owner approves on TikTok. The callback stores the token. */
export async function connectTikTok(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'tiktok') back('failed');
  if (!hasTokenKey()) back('not_ready');
  const clientKey = process.env.TIKTOK_CLIENT_KEY ?? '';
  if (!clientKey || !process.env.TIKTOK_CLIENT_SECRET) back('tiktok_not_set_up');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=tiktok_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), {
    provider: 'tiktok', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS,
    ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}),
  });
  redirect(tiktokAuthorizeUrl(clientKey, callbackUrl(origin, 'tiktok'), state));
}

/** Starts YouTube sign-in on Google's own screen. The callback checks the channel and stores the tokens. */
export async function connectYouTube(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'youtube') back('failed');
  if (!hasTokenKey()) back('not_ready');
  const app = await platformApp('youtube');
  if (!app) return back('youtube_not_set_up');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=youtube_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), {
    provider: 'youtube', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS,
    ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}),
  });
  redirect(youtubeAuthorizeUrl(app.appId, callbackUrl(origin, 'youtube'), state));
}

/** Starts Pinterest sign-in. The owner approves on Pinterest; /api/connect/pinterest/callback stores the tokens. */
export async function connectPinterest(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'pinterest') back('failed');
  if (!hasTokenKey()) back('not_ready');
  const app = await platformApp('pinterest');
  if (!app) return back('pinterest_not_set_up');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=pinterest_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), {
    provider: 'pinterest', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS,
    ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}),
  });
  redirect(pinterestAuthorizeUrl(app.appId, callbackUrl(origin, 'pinterest'), state));
}

/** Starts X sign-in (OAuth 2.0 with PKCE). The owner approves on X. The callback stores the tokens. */
export async function connectX(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'x') back('failed');
  if (!hasTokenKey()) back('not_ready');
  const app = await xApp();
  if (!app) back('x_not_set_up');
  // Connecting reads the account from X, which X charges for: nothing goes to X until a monthly cap is set.
  if ((await xMonthlyCap()) === 0) back('x_off');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=x_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), {
    provider: 'x', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS,
    ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}),
  });
  redirect(xAuthorizeUrl(app!.clientId, callbackUrl(origin, 'x'), state, pkceVerifier(tokenKey(), nonce)));
}

/** Starts LinkedIn sign-in for a member's own profile. The owner approves on LinkedIn. The callback stores the token. */
export async function connectLinkedIn(workspaceId: string, accountId: string, form?: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const back = (notice: string): never => redirect(linkReturn(form?.get('back'), workspaceId, notice));
  const { data: account } = await adminClient().from('social_accounts').select('id, platform')
    .eq('id', accountId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'linkedin') back('failed');
  if (!hasTokenKey()) back('not_ready');
  const app = await linkedinApp();
  if (!app) back('linkedin_not_set_up');

  const origin = await appOrigin();
  const host = (await headers()).get('host');
  if (host && host !== new URL(origin).host) redirect(`${origin}/w/${workspaceId}/accounts?notice=linkedin_use_main_address`);

  const nonce = newNonce();
  (await cookies()).set(STATE_COOKIE, nonce, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/api/connect', maxAge: STATE_TTL_MS / 1000,
  });
  const state = sealState(tokenKey(), {
    provider: 'linkedin', workspaceId, accountId, userId, nonce, expiresAt: Date.now() + STATE_TTL_MS,
    ...(form?.get('back') === 'link' ? { back: 'link' as const } : {}),
  });
  redirect(linkedinAuthorizeUrl(app!.clientId, callbackUrl(origin, 'linkedin'), state));
}

export async function postByHand(workspaceId: string, accountId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.disconnect');
  const { error } = await adminClient().rpc('account_post_by_hand', { p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId });
  const code = !error ? 'by_hand' : /owner_only/.test(error.message) ? 'owner_only'
    : /runner_busy/.test(error.message) ? 'run_busy' : /has_open_posts/.test(error.message) ? 'busy' : 'failed';
  redirect(`/w/${workspaceId}/accounts?notice=${code}`);
}

// X Premium lets an account post long posts. X does not tell us without a connection, so the owner says so here.
export async function setXPremium(workspaceId: string, accountId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const { error } = await adminClient().rpc('set_account_caption_max', {
    p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId, p_max: form.get('premium') === 'on' ? X_PREMIUM_MAX : null,
  });
  redirect(`/w/${workspaceId}/accounts?notice=${error ? 'failed' : 'limit_saved'}`);
}

// Accounts marked here start ticked on every new post in this business.
export async function setCrosspostDefault(workspaceId: string, accountId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const { error } = await adminClient().rpc('set_account_crosspost_default', {
    p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId, p_on: form.get('on_for_new') === 'on',
  });
  redirect(`/w/${workspaceId}/accounts?notice=${error ? 'failed' : 'default_saved'}`);
}

// Removing an account is on the irreversible list, so the page asks first (?remove=<id>) and only the
// confirm form calls this. remove_account_cancelling cancels its waiting posts and removes it in one
// step: if the removal is refused, no post is cancelled.
export async function removeAccount(workspaceId: string, accountId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.disconnect');
  const { data: cancelled, error } = await adminClient().rpc('remove_account_cancelling', {
    p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId,
  });
  const code = !error ? `removed&cancelled=${Number(cancelled ?? 0)}`
    : /runner_busy/.test(error.message) ? 'run_busy' : /has_open_posts/.test(error.message) ? 'busy' : 'failed';
  redirect(`/w/${workspaceId}/accounts?notice=${code}`);
}
