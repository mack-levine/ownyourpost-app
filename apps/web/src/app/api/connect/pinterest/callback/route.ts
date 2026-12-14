import { NextResponse, type NextRequest } from 'next/server';
import { PinterestAuthError, pinterestSignIn } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl, platformApp } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';

export const dynamic = 'force-dynamic';

// Pinterest sends the owner back here after they approve (or cancel) on Pinterest. As with the other sign-ins,
// nothing is trusted from the address alone: the signed state says which account it is for and who started it,
// and the cookie ties it to this browser.
export async function GET(request: NextRequest) {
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
  if (!state || state.provider !== 'pinterest' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');
  if (q.get('error')) return back('pinterest_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');
  const app = await platformApp('pinterest');
  if (!app) return back('pinterest_not_set_up');

  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'pinterest') return back('failed');

  let got;
  try {
    got = await pinterestSignIn({ ...app, redirectUri: callbackUrl(origin, 'pinterest'), code });
  } catch (e) {
    if (e instanceof PinterestAuthError) console.warn(`pinterest sign-in refused: ${e.code} ${e.message.slice(0, 160)}`);
    return back(e instanceof PinterestAuthError ? 'pinterest_refused' : 'pinterest_down');
  }
  const wanted = String(account.handle).replace(/^@/, '').toLowerCase();
  if (got.tokens.username.toLowerCase() !== wanted) return back('wrong_pinterest_account');
  // Apps registered since 2026-09-14 may not read boards of personal accounts (PINNER_DATA_ACCESS_DENIED).
  if (!got.business) return back('pinterest_not_business');

  const { error } = await db.rpc('connect_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(got.tokens), state.accountId),
  });
  if (error) return back(/owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed');
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
