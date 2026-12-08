// Instagram sign-in through Meta's Unified login. Platform notes: docs/platforms/instagram.md (re-read
// 2026-12-03). Meta stopped offering Instagram Login to new apps ("API setup with Instagram login is not
// available for newer apps"), so the owner now approves on Facebook's Login for Business screen, which
// takes a configuration made in Meta's dashboard instead of a list of permissions. They pick their business
// portfolio and the Instagram accounts Own Your Post may use; Own Your Post never sees a password.
//
// What comes back is a business integration system user token for that portfolio. With the configuration
// set to never expire, it has no end date and is not renewed: when it stops working, the owner connects
// again. Everything runs on graph.facebook.com.
import type { Fetch } from '../bluesky/xrpc';
import { FACEBOOK_GRAPH, graph, META_VERSION } from './graph';

const V = `/${META_VERSION}`;
export const INSTAGRAM_LOGIN_DIALOG = `https://www.facebook.com${V}/dialog/oauth`;

/** One Instagram professional account the owner let Own Your Post use. */
export interface InstagramAccount { userId: string; username: string }

/** What Own Your Post keeps for a connected Instagram account (encrypted at rest by the app). */
export interface InstagramTokens {
  /** Which sign-in made this record. Records from the old Instagram Login are refused. */
  via: 'unified';
  /** The professional account's id, used for posting. */
  userId: string;
  username: string;
  accessToken: string;
  /** Milliseconds since the epoch. */
  obtainedAt: number;
  /** The business portfolio the owner chose at sign-in, when Meta said. */
  clientBusinessId?: string;
}

/**
 * The address that starts sign-in. `configId` is the Login for Business configuration's ID, which
 * replaces `scope`; Meta says it is not a secret. `appId` is the Meta app's own ID.
 */
export function instagramAuthorizeUrl(appId: string, redirectUri: string, state: string, configId: string): string {
  const u = new URL(INSTAGRAM_LOGIN_DIALOG);
  u.searchParams.set('client_id', appId);
  u.searchParams.set('config_id', configId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  // A system user token comes back as a code only when this is set (Login for Business docs).
  u.searchParams.set('override_default_response_type', 'true');
  u.searchParams.set('state', state);
  return u.toString();
}

export interface InstagramSignIn {
  appId: string;
  appSecret: string;
  /** Must be the very address the sign-in started with. */
  redirectUri: string;
  code: string;
  fetch?: Fetch;
  now?: () => number;
}

export interface InstagramSignedIn {
  accessToken: string;
  accounts: InstagramAccount[];
  /** True when the list was cut short at the page limit, so an account not in it may still have been included. */
  incomplete?: boolean;
  clientBusinessId?: string;
  obtainedAt: number;
}

/** Pages of 100 read at most, unless the account wanted turns up first. */
const MAX_PAGES = 20;

/**
 * Trades the code for the portfolio's token and reads which Instagram accounts it may use, stopping early once
 * `want` (a username) is among them. Throws GraphError on refusal.
 */
export async function instagramSignIn(o: InstagramSignIn & { want?: string }): Promise<InstagramSignedIn> {
  const http = o.fetch ?? fetch;
  const obtainedAt = (o.now ?? Date.now)();
  const out = await graph<{ access_token?: unknown }>(http, FACEBOOK_GRAPH, `${V}/oauth/access_token`, {
    params: { client_id: o.appId, client_secret: o.appSecret, redirect_uri: o.redirectUri, code: o.code.replace(/#_$/, '') },
  });
  if (typeof out?.access_token !== 'string' || !out.access_token) throw new Error('Facebook sign-in answered without a token');
  const token = out.access_token;

  const accounts: InstagramAccount[] = [];
  const want = o.want?.replace(/^@/, '').toLowerCase();
  let incomplete = false;
  // Every page is asked for at the same fixed address; only Meta's cursor is taken from its answer, so an
  // answer can never send the token anywhere else.
  let after: string | undefined;
  for (let i = 0; ; i++) {
    if (i === MAX_PAGES) { incomplete = true; break; }
    const page = await graph<{ data?: unknown; paging?: { next?: unknown; cursors?: { after?: unknown } } } | undefined>(
      http, FACEBOOK_GRAPH, `${V}/me/assigned_instagram_accounts`, { params: { fields: 'id,username', limit: 100, after }, token });
    for (const a of Array.isArray(page?.data) ? page.data as { id?: unknown; username?: unknown }[] : []) {
      if (typeof a?.id === 'string' && /^[0-9]{1,30}$/.test(a.id) && typeof a.username === 'string' && a.username) {
        accounts.push({ userId: a.id, username: a.username });
      }
    }
    if (want && accounts.some((a) => a.username.toLowerCase() === want)) break;
    if (typeof page?.paging?.next !== 'string') break;
    const cursor = page.paging.cursors?.after;
    // Meta says there is more but gives no way on: the list is not complete.
    if (typeof cursor !== 'string' || !cursor || cursor === after) { incomplete = true; break; }
    after = cursor;
  }

  // Kept only to tell the owner which portfolio an account came through; the sign-in works without it.
  let clientBusinessId: string | undefined;
  try {
    const me = await graph<{ client_business_id?: unknown }>(http, FACEBOOK_GRAPH, `${V}/me`, { params: { fields: 'client_business_id' }, token });
    if (typeof me?.client_business_id === 'string' && me.client_business_id) clientBusinessId = me.client_business_id;
  } catch {
    // not needed to post
  }
  return { accessToken: token, accounts, ...(incomplete ? { incomplete } : {}), ...(clientBusinessId ? { clientBusinessId } : {}), obtainedAt };
}

/** The record to keep for the account whose username is `handle`, or null when the owner did not include it. */
export function instagramTokensFor(s: InstagramSignedIn, handle: string): InstagramTokens | null {
  const want = handle.replace(/^@/, '').toLowerCase();
  const a = s.accounts.find((x) => x.username.toLowerCase() === want);
  if (!a) return null;
  return {
    via: 'unified', userId: a.userId, username: a.username, accessToken: s.accessToken, obtainedAt: s.obtainedAt,
    ...(s.clientBusinessId ? { clientBusinessId: s.clientBusinessId } : {}),
  };
}

export const isInstagramTokens = (v: unknown): v is InstagramTokens => {
  const t = v as Partial<InstagramTokens> | null;
  return !!t && t.via === 'unified' && [t.userId, t.username, t.accessToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.obtainedAt === 'number';
};
