import { NextResponse, type NextRequest } from 'next/server';
import { YouTubeAuthError, youtubeSignIn } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl, platformApp } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';

export const dynamic = 'force-dynamic';

// Google sends the owner back here after they approve Own Your Post for their YouTube channel. Like TikTok's:
// the state proves the round trip, the channel must be the account's, and the tokens are sealed.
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
  if (!state || state.provider !== 'youtube' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');
  if (q.get('error')) return back('youtube_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');

  const app = await platformApp('youtube');
  if (!app) return back('youtube_not_set_up');

  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'youtube') return back('failed');

  let tokens;
  try {
    tokens = await youtubeSignIn({ clientId: app.appId, clientSecret: app.appSecret, redirectUri: callbackUrl(origin, 'youtube'), code });
  } catch (e) {
    if (e instanceof YouTubeAuthError) console.warn(`youtube sign-in refused: ${e.code} ${e.message.slice(0, 160)}`);
    const why = e instanceof YouTubeAuthError ? e.code : '';
    return back(why === 'scope_missing' ? 'youtube_scopes' : why === 'no_channel' ? 'youtube_no_channel' : e instanceof YouTubeAuthError ? 'youtube_refused' : 'youtube_down');
  }
  // The account was linked by its @handle, or by its channel ID for a channel with no handle.
  const wanted = String(account.handle).replace(/^@/, '').toLowerCase();
  if (wanted !== tokens.handle && wanted !== tokens.channelId.toLowerCase()) return back('wrong_youtube_account');

  const { error } = await db.rpc('connect_youtube_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), state.accountId),
  });
  if (error) return back(/owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'youtube_has_posts' : 'failed');
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
