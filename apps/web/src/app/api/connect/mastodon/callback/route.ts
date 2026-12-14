import { NextResponse, type NextRequest } from 'next/server';
import { ApiError, mastodonMaxCharacters, mastodonSignIn, parseMastodonHandle } from '@sentstamp/connectors';
import { mastodonAppFor, mastodonTrouble, saveConnection } from '@/lib/free-connect';
import { linkReturn } from '@/lib/link-accounts';
import { openState, STATE_COOKIE } from '@/lib/oauth-state';
import { can, isRole } from '@/lib/permissions';
import { appOrigin, callbackUrl } from '@/lib/platform-apps';
import { publicFetch } from '@/lib/public-fetch';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, tokenKey } from '@/lib/token-box';

export const dynamic = 'force-dynamic';

// Where the owner's Mastodon server sends them back after they approve (or cancel). The sign-in was started by
// connectMastodon. As with the Meta platforms, nothing is trusted from the address alone: the signed state says
// which account this is for, the cookie says it is the same browser, and the person must still be signed in to
// Own Your Post as the one who started it, with the right to connect accounts. The server is read again from the
// account's handle, never from the address.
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
  if (!state || state.provider !== 'mastodon' || state.userId !== auth.user.id) return home('/?notice=connect_expired');

  const back = (notice: string) => home(linkReturn(state.back, state.workspaceId, notice));
  const { data: m } = await supabase.from('memberships').select('role').eq('workspace_id', state.workspaceId).eq('user_id', auth.user.id).maybeSingle();
  if (!isRole(m?.role) || !can(m.role, 'account.connect')) return home('/');

  if (q.get('error')) return back('mastodon_cancelled');
  const code = q.get('code');
  if (!code) return back('failed');

  const { data: account } = await adminClient().from('social_accounts').select('id, platform, handle')
    .eq('id', state.accountId).eq('workspace_id', state.workspaceId).is('removed_at', null).maybeSingle();
  if (!account || account.platform !== 'mastodon') return back('failed');
  const server = parseMastodonHandle(String(account.handle));
  if (!server) return back('mastodon_bad_handle');

  const redirectUri = callbackUrl(origin, 'mastodon');
  let tokens;
  try {
    const app = await mastodonAppFor(server.origin, redirectUri, origin);
    tokens = await mastodonSignIn({ origin: server.origin, app, redirectUri, code, fetch: publicFetch });
  } catch (e) {
    // Only our own words: the server chose its error text and could echo a code or secret into it.
    if (e instanceof ApiError) console.warn(`mastodon sign-in refused: HTTP ${e.status} (${e.kind})`);
    return back(mastodonTrouble(e));
  }
  if (tokens.username.toLowerCase() !== server.username) return back('wrong_mastodon_account');
  const saved = await saveConnection(auth.user.id, state.workspaceId, state.accountId, tokens);
  // The server's own post length limit (many allow more than 500). Best effort: without it the default applies.
  const max = await mastodonMaxCharacters(publicFetch, server.origin);
  if (max) await adminClient().rpc('set_account_caption_detected', { p_account_id: state.accountId, p_max: max });
  return back(saved);
}
