import { NextResponse, type NextRequest } from 'next/server';
import { TikTokAuthError, tiktokSignIn } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';

export const dynamic = 'force-dynamic';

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
  if (!state || state.provider !== 'tiktok' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');
  if (q.get('error')) return back('tiktok_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');

  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  if (!clientKey || !clientSecret) return back('tiktok_not_set_up');

  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'tiktok') return back('failed');

  let tokens;
  try {
    tokens = await tiktokSignIn({ clientKey, clientSecret, redirectUri: callbackUrl(origin, 'tiktok'), code });
  } catch (e) {
    if (e instanceof TikTokAuthError) console.warn(`tiktok sign-in refused: ${e.code} ${e.message.slice(0, 160)}`);
    return back(e instanceof TikTokAuthError ? 'tiktok_refused' : 'tiktok_down');
  }
  const wanted = String(account.handle).replace(/^@/, '').toLowerCase();
  if (!tokens.username || tokens.username.toLowerCase() !== wanted) return back('wrong_tiktok_account');

  const { error } = await db.rpc('connect_tiktok_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), state.accountId),
    p_token_expires_at: new Date(tokens.expiresAt).toISOString(),
  });
  if (error) return back(/owner_only/.test(error.message) ? 'owner_only' : 'failed');
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
