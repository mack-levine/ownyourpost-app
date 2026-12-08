// Facebook Page sign-in (Facebook Login, OAuth code flow). Platform notes: docs/platforms/facebook-pages.md
// (2026-12-02). The owner approves on Facebook's own screen; Own Your Post never sees a password. The person's
// token is used once to read their Pages and is not kept; what is kept is one Page's own token, which Meta
// says has no expiration date.
import type { Fetch } from '../bluesky/xrpc';
import { FACEBOOK_GRAPH, graph, META_VERSION } from './graph';

/** Posting, and reading each post's numbers (read_insights for views and reach). */
export const FACEBOOK_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights'] as const;

/** What Own Your Post keeps for a connected Page (encrypted at rest by the app). */
export interface FacebookPageTokens {
  pageId: string;
  pageName: string;
  /** The app-scoped id of the person who approved. A removal request names it. */
  userId: string;
  accessToken: string;
  obtainedAt: number;
}

export interface FacebookPage { id: string; name: string; username?: string; accessToken: string; mayPost: boolean }

export function facebookAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const u = new URL(`https://www.facebook.com/${META_VERSION}/dialog/oauth`);
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', FACEBOOK_SCOPES.join(','));
  // Ask again for anything declined last time, so a Page left out by mistake can be ticked.
  u.searchParams.set('auth_type', 'rerequest');
  return u.toString();
}

export interface FacebookSignIn {
  appId: string;
  appSecret: string;
  /** Must be the very address the sign-in started with. */
  redirectUri: string;
  code: string;
  fetch?: Fetch;
}

const PAGE_LIMIT = 100;
const MAX_READS = 10;

/** Trades the code for the Pages the person approved. Throws GraphError on refusal. */
export async function facebookSignIn(o: FacebookSignIn): Promise<{ userId: string; pages: FacebookPage[] }> {
  const http = o.fetch ?? fetch;
  const V = `/${META_VERSION}`;
  const short = await graph<{ access_token?: unknown }>(http, FACEBOOK_GRAPH, `${V}/oauth/access_token`, {
    params: { client_id: o.appId, client_secret: o.appSecret, redirect_uri: o.redirectUri, code: o.code },
  });
  if (typeof short?.access_token !== 'string' || !short.access_token) throw new Error('Facebook sign-in answered without a token');
  // Page tokens read with a long-lived token do not expire; read with a short one they would.
  const long = await graph<{ access_token?: unknown }>(http, FACEBOOK_GRAPH, `${V}/oauth/access_token`, {
    params: { grant_type: 'fb_exchange_token', client_id: o.appId, client_secret: o.appSecret, fb_exchange_token: short.access_token },
  });
  if (typeof long?.access_token !== 'string' || !long.access_token) throw new Error('Facebook sign-in answered without a long-lived token');
  const me = await graph<{ id?: unknown }>(http, FACEBOOK_GRAPH, `${V}/me`, { params: { fields: 'id' }, token: long.access_token });
  if (typeof me?.id !== 'string' || !me.id) throw new Error('Facebook sign-in answered without a person');

  const pages: FacebookPage[] = [];
  let after: string | undefined;
  for (let i = 0; i < MAX_READS; i++) {
    const out = await graph<{ data?: unknown; paging?: { cursors?: { after?: unknown }; next?: unknown } }>(http, FACEBOOK_GRAPH, `${V}/me/accounts`, {
      params: { fields: 'id,name,username,access_token,tasks', limit: PAGE_LIMIT, after }, token: long.access_token,
    });
    if (!Array.isArray(out?.data)) throw new Error('Facebook answered the Page list in a shape we do not know');
    for (const p of out.data as Record<string, unknown>[]) {
      if (typeof p?.id !== 'string' || typeof p.name !== 'string' || typeof p.access_token !== 'string' || !p.access_token) continue;
      pages.push({
        id: p.id, name: p.name, accessToken: p.access_token, ...(typeof p.username === 'string' && p.username ? { username: p.username } : {}),
        mayPost: !Array.isArray(p.tasks) || p.tasks.includes('CREATE_CONTENT'),
      });
    }
    const next = out.paging?.cursors?.after;
    if (!out.paging?.next || typeof next !== 'string' || !next) break;
    after = next;
  }
  return { userId: me.id, pages };
}

/**
 * The Page this account's handle means: its username or its number. Never its name, which two Pages may
 * share: a Page left out by mistake must not be swapped for another one.
 */
export function pageForHandle(pages: FacebookPage[], handle: string): FacebookPage | null {
  const want = handle.replace(/^@/, '').toLowerCase();
  return pages.find((p) => p.id === want || p.username?.toLowerCase() === want) ?? null;
}
