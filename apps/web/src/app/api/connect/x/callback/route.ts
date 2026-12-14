import { NextResponse, type NextRequest } from 'next/server';
import { XAuthError, xPlanMax, xSignIn } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { openState, pkceVerifier, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';
import { xApp, xSpend } from '@/lib/x-connect';

export const dynamic = 'force-dynamic';

// Where X sends the owner back after they approve (or cancel). Started by connectX on the Accounts page. As
// with the other sign-ins, the signed state names the account, the cookie ties it to this browser, and the
// person must still be signed in as the one who started it, with the right to connect accounts.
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
  if (!state || state.provider !== 'x' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');
  if (q.get('error')) return back('x_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');

  const app = await xApp();
  if (!app) return back('x_not_set_up');
  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'x') return back('failed');
  // Signing in reads the account from X, which X charges for, so it counts as one post against this month's cap.
  const spend = xSpend(db);
  let slot;
  try { slot = await spend.reserve(); } catch { return back('failed'); }
  if (!slot.ok) return back(slot.cap > 0 ? 'x_cap_used' : 'x_off');

  let tokens, subscriptionType;
  try {
    ({ tokens, subscriptionType } = await xSignIn({ app, redirectUri: callbackUrl(origin, 'x'), code, codeVerifier: pkceVerifier(tokenKey(), state.nonce) }));
  } catch (e) {
    // X's reason helps fix a wrong client ID, secret or return address. It never contains the secret.
    if (e instanceof XAuthError) console.warn(`x sign-in refused: ${e.status} ${e.code} ${e.message.slice(0, 160)}`);
    // Refused before the billed account read, so the slot goes back. A network failure keeps it: the read may have gone out.
    if (e instanceof XAuthError && e.code !== 'profile' && e.code !== 'no_refresh_token') await spend.release(slot.month).catch(() => undefined);
    return back(e instanceof XAuthError ? 'x_refused' : 'x_down');
  }
  const wanted = String(account.handle).replace(/^@/, '').toLowerCase();
  if (tokens.username.toLowerCase() !== wanted) return back('wrong_x_account');

  const { error } = await db.rpc('connect_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), state.accountId),
    // The two-hour token is renewed by each run, so there is no end date for the owner to watch.
    p_token_expires_at: null,
  });
  if (error) return back(/owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed');
  // Every paid X plan (Basic, Premium, Premium+) takes long posts; None goes back to 280. An owner's own setting still wins.
  await db.rpc('set_account_caption_detected', { p_account_id: state.accountId, p_max: xPlanMax(subscriptionType ?? null) });
  // Marks the account healthy and puts back any posts that were held while it was disconnected.
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
