// Live Pinterest tokens for the publishing engine. Read once per run. The access token lasts 30 days and the
// refresh token 60; once the access token is 5 days old it is renewed (which also renews the refresh token)
// and saved back. shortcut: an account with no post for 60 days must be connected again; a daily renewal job
// would fix that if it turns out to matter.
import {
  ApiError, PinterestAuthError, pinterestNeedsRenewal, refreshPinterestToken,
  type Fetch, type PinterestApp, type PinterestSessionProvider, type PinterestTokens,
} from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { oncePerAccount } from './token-sessions';
import { open, seal } from './token-box';

// The connector turns this into "Pinterest no longer accepts the saved connection. Connect it again."
const needsReconnect = (why: string) => new ApiError(401, 'reconnect', why, 'auth');

export const isPinterestTokens = (v: unknown): v is PinterestTokens => {
  const t = v as Partial<PinterestTokens> | null;
  return !!t && [t.username, t.accessToken, t.refreshToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.expiresAt === 'number' && typeof t.refreshExpiresAt === 'number';
};

export function pinterestSessions(
  store: SecretStore, key: Buffer, app: () => Promise<PinterestApp | null>,
  opts: { fetch?: Fetch; now?: () => number; log?: (msg: string) => void } = {},
): PinterestSessionProvider {
  const now = opts.now ?? Date.now;
  return oncePerAccount(async (accountId) => {
    const row = await store.load(accountId);
    if (!row) throw needsReconnect('This account has no saved Pinterest sign-in.');
    let tokens: unknown;
    try {
      tokens = JSON.parse(open(key, row.ciphertext, accountId));
    } catch {
      throw needsReconnect('The saved Pinterest sign-in could not be read.');
    }
    if (!isPinterestTokens(tokens)) throw needsReconnect('The saved Pinterest sign-in is incomplete.');
    let current: PinterestTokens = tokens;

    if (pinterestNeedsRenewal(current, now())) {
      const creds = await app();
      try {
        if (!creds) throw new Error('Pinterest app not set up');
        const fresh = await refreshPinterestToken(current, { ...creds, ...(opts.fetch ? { fetch: opts.fetch } : {}), now });
        // Each renewal hands out a new refresh token, so losing this write would cost the newer one; it is logged.
        if (!(await store.save(accountId, seal(key, JSON.stringify(fresh), accountId), row.version))) {
          opts.log?.(`pinterest token for ${accountId} was replaced while this run renewed it`);
        }
        current = fresh;
      } catch (e) {
        // Pinterest refused the refresh token (not an outage or a rate limit): only a new sign-in helps.
        if (e instanceof PinterestAuthError && (e.status === 400 || e.status === 401)) throw needsReconnect('Pinterest refused to renew the saved sign-in.');
        opts.log?.(`pinterest token for ${accountId} was not renewed this run`);
        // The refresh token may still work: an outage or rate limit is tried again later, not a reconnect.
        if (current.expiresAt <= now() && current.refreshExpiresAt > now()) {
          throw new ApiError(503, 'renew_later', 'Pinterest could not renew the saved sign-in just now', 'server');
        }
      }
    }
    if (current.expiresAt <= now()) throw needsReconnect('The saved Pinterest sign-in has run out.');
    return { accessToken: current.accessToken };
  });
}
