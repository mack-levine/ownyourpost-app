// An authenticated Bluesky account. The connector only sees BlueskySession; how it signs requests
// (app-password JWTs today, OAuth with DPoP once the app has a public address) stays behind it.
import { xrpc, XrpcError, type Fetch } from './xrpc';

export const BSKY_ENTRYWAY = 'https://bsky.social';

export interface BlueskySession {
  did: string;
  handle: string;
  /** The account's own PDS, from its DID document. */
  pdsUrl: string;
  /** fetch with this account's authorization attached. */
  fetch: Fetch;
}

/** Looks up the live session for one of our social_accounts rows. */
export type SessionProvider = (accountId: string) => Promise<BlueskySession>;

/** What must be kept, in the secret store only, to resume an app-password session. Never the password. */
export interface AppPasswordTokens {
  did: string;
  handle: string;
  pdsUrl: string;
  accessJwt: string;
  refreshJwt: string;
}

interface SessionOutput {
  accessJwt: string;
  refreshJwt: string;
  handle: string;
  did: string;
  didDoc?: { service?: { id?: string; type?: string; serviceEndpoint?: string }[] };
  active?: boolean;
  status?: string;
}

function pdsFrom(out: SessionOutput, fallback: string): string {
  const svc = out.didDoc?.service?.find((s) => s.id?.endsWith('#atproto_pds') && typeof s.serviceEndpoint === 'string');
  return svc?.serviceEndpoint ?? fallback;
}

const tokensFrom = (out: SessionOutput, fallbackPds: string): AppPasswordTokens => ({
  did: out.did, handle: out.handle, pdsUrl: pdsFrom(out, fallbackPds), accessJwt: out.accessJwt, refreshJwt: out.refreshJwt,
});

/**
 * Exchange a handle and app password for tokens. The password is used once and never stored.
 * Bluesky allows 30 of these per 5 minutes and 300 a day per account.
 */
export async function loginWithAppPassword(identifier: string, appPassword: string, opts: { service?: string; fetch?: Fetch } = {}): Promise<AppPasswordTokens> {
  const service = opts.service ?? BSKY_ENTRYWAY;
  const out = await xrpc<SessionOutput>({ serviceUrl: service, fetch: opts.fetch ?? fetch }, 'com.atproto.server.createSession', {
    json: { identifier, password: appPassword },
  });
  if (out.active === false) throw new XrpcError(403, 'AccountInactive', `This Bluesky account is ${out.status ?? 'inactive'}.`, new Headers());
  return tokensFrom(out, service);
}

const isExpired = (e: unknown) =>
  e instanceof XrpcError && (e.error === 'ExpiredToken' || (e.status === 401 && e.error !== 'InvalidToken'));

/**
 * A session over app-password tokens. On an expired access token it refreshes once (single-flight:
 * refresh tokens are single-use) and hands the new tokens to `onRefresh` to save.
 */
export function appPasswordSession(tokens: AppPasswordTokens, opts: { fetch?: Fetch; onRefresh?: (t: AppPasswordTokens) => Promise<void> } = {}): BlueskySession {
  const base = opts.fetch ?? fetch;
  let current = tokens;
  let refreshing: Promise<void> | null = null;

  const withAuth = (init: RequestInit | undefined, jwt: string): RequestInit => ({
    ...init, headers: { ...(init?.headers as Record<string, string> | undefined), authorization: `Bearer ${jwt}` },
  });

  const refresh = () => {
    refreshing ??= (async () => {
      const out = await xrpc<SessionOutput>({ serviceUrl: current.pdsUrl, fetch: (u, i) => base(u, withAuth(i, current.refreshJwt)) },
        'com.atproto.server.refreshSession', { method: 'POST' });
      current = tokensFrom(out, current.pdsUrl);
      await opts.onRefresh?.(current);
    })().finally(() => { refreshing = null; });
    return refreshing;
  };

  const authed: Fetch = async (input, init) => {
    const res = await base(input, withAuth(init, current.accessJwt));
    if (res.status !== 400 && res.status !== 401) return res;
    const body = await res.clone().json().catch(() => ({})) as { error?: string };
    if (!isExpired(new XrpcError(res.status, body.error ?? 'HttpError', '', res.headers))) return res;
    await refresh();
    return base(input, withAuth(init, current.accessJwt));
  };

  return {
    get did() { return current.did; },
    get handle() { return current.handle; },
    get pdsUrl() { return current.pdsUrl; },
    fetch: authed,
  };
}
