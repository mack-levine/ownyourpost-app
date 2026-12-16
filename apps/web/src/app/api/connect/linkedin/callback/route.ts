import { NextResponse, type NextRequest } from 'next/server';
import { LinkedInAuthError, linkedinSignIn } from '@sentstamp/connectors';
import { can, isRole } from '@/lib/permissions';
import { webEngine } from '@/lib/engine';
import { linkReturn } from '@/lib/link-accounts';
import { linkedinApp } from '@/lib/linkedin-connect';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { appOrigin, callbackUrl } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, open, seal, tokenKey } from '@/lib/token-box';

export const dynamic = 'force-dynamic';

// Where LinkedIn sends the owner back after they approve (or cancel). Started by connectLinkedIn on the Accounts
// page. As with the other sign-ins, the signed state names the account, the cookie ties it to this browser, and
// the person must still be signed in as the one who started it, with the right to connect accounts.
// LinkedIn shares no profile address with a self-serve app, so the member who approved cannot be matched to the
// handle typed here; the account is saved with that member's id, and the owner sees the member's name.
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
  if (!state || state.provider !== 'linkedin' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');
  if (q.get('error')) return back('linkedin_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');

  const app = await linkedinApp();
  if (!app) return back('linkedin_not_set_up');
  const db = adminClient();
  const { data: account } = await db.from('social_accounts').select('id, platform')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'linkedin') return back('failed');

  let tokens;
  try {
    tokens = await linkedinSignIn({ app, redirectUri: callbackUrl(origin, 'linkedin'), code });
  } catch (e) {
    // LinkedIn's reason helps fix a wrong client ID, secret, product or redirect address. It never contains the secret.
    if (e instanceof LinkedInAuthError) console.warn(`linkedin sign-in refused: ${e.status} ${e.code} ${e.message.slice(0, 160)}`);
    return back(e instanceof LinkedInAuthError ? 'linkedin_refused' : 'linkedin_down');
  }

  // The account saved before with a different LinkedIn member is not silently swapped to another person.
  const { data: prior } = await db.from('account_secrets').select('ciphertext').eq('account_id', state.accountId).maybeSingle();
  if (prior?.ciphertext) {
    try {
      const was = JSON.parse(open(tokenKey(), prior.ciphertext, state.accountId)) as { personId?: unknown };
      if (typeof was.personId === 'string' && was.personId !== tokens.personId) return back('wrong_linkedin_account');
    } catch { /* unreadable: replaced below */ }
  }

  const { error } = await db.rpc('connect_account', {
    p_actor: auth.user.id, p_workspace_id: state.workspaceId, p_account_id: state.accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), state.accountId),
    // No refresh token: the 60-day end date drives the "connection expiring" alert a week before.
    p_token_expires_at: new Date(tokens.expiresAt).toISOString(),
  });
  if (error) return back(/owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed');
  // Marks the account healthy and puts back any posts that were held while it was disconnected.
  await webEngine().reconnected(state.accountId, { kind: 'user', id: auth.user.id });
  return back('connected');
}
