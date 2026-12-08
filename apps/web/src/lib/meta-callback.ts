import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { GraphError } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl, META_PROVIDERS, platformApp, type MetaProvider } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';

/** What a platform's sign-in gave: what to keep, or the reason it cannot be used. */
export type SignedIn = { tokens: object; expiresAt: number | null } | { notice: string };
export interface SignInInput { appId: string; appSecret: string; redirectUri: string; code: string; handle: string }

// Where Threads, Instagram or Facebook sends the owner back after they approve (or cancel) on its own
// screen. The sign-in was started by connectMeta on the Accounts page. Nothing is trusted from the address
// alone: the signed state says which account this is for, the cookie says it is the same browser, and the
// person must still be signed in to Own Your Post as the one who started it, with the right to connect accounts.
export async function metaCallback(request: NextRequest, provider: MetaProvider, signIn: (i: SignInInput) => Promise<SignedIn>) {
  const { platform } = META_PROVIDERS[provider];
  const origin = await appOrigin();
  const q = request.nextUrl.searchParams;
  const home = (path: string) => {
    const res = NextResponse.redirect(`${origin}${path}`);
    res.cookies.set(STATE_COOKIE, '', { path: '/api/connect', maxAge: 0 });
    return res;
  };

  const supabase = await userClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return home('/login');
  if (!hasTokenKey()) return home('/');
  const state = openState(tokenKey(), q.get('state'), request.cookies.get(STATE_COOKIE)?.value);
  if (!state || state.provider !== provider || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');

  if (q.get('error')) return back(`${provider}_cancelled`);
  const code = q.get('code');
  if (!code) return back('failed');

  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== platform) return back('failed');
  const app = await platformApp(provider);
  if (!app) return back(`${provider}_not_set_up`);

  let got: SignedIn;
  try {
    got = await signIn({ appId: app.appId, appSecret: app.appSecret, redirectUri: callbackUrl(origin, provider), code, handle: String(account.handle).replace(/^@/, '') });
  } catch (e) {
    // Meta's reason helps us fix a wrong app ID, secret or return address. It never contains the secret.
    if (e instanceof GraphError) console.warn(`${provider} sign-in refused: ${e.status} ${e.code ?? e.type} ${e.message.slice(0, 200)}`);
    return back(e instanceof GraphError ? `${provider}_refused` : `${provider}_down`);
  }
  if ('notice' in got) return back(got.notice);

  const { error } = await db.rpc('connect_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(got.tokens), state.accountId),
    p_token_expires_at: got.expiresAt === null ? null : new Date(got.expiresAt).toISOString(),
  });
  if (error) {
    return back(/owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed');
  }
  // Marks the account healthy and puts back any posts that were held while it was disconnected.
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
