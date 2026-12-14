// Live X tokens for the publishing engine. Read once per run. A token in its last ten minutes is renewed,
// and because X's refresh token works only once, the new pair is saved straight away.
import { ApiError, GraphError, refreshXToken, XAuthError, xNeedsRenewal, type XApp, type XSessionProvider, type XTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { seal } from './token-box';
import { loadTokens, oncePerAccount, type SessionOptions } from './token-sessions';

// The X connector turns this into "X no longer accepts Own Your Post's saved connection. Connect it again."
const reconnect = (why: string) => new ApiError(401, 'reconnect', why, 'auth');

export const isXTokens = (v: unknown): v is XTokens => {
  const t = v as Partial<XTokens> | null;
  return !!t && [t.userId, t.username, t.accessToken, t.refreshToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.expiresAt === 'number';
};

export function xSessions(store: SecretStore, key: Buffer, app: () => Promise<XApp | null>, opts: SessionOptions = {}): XSessionProvider {
  const now = opts.now ?? Date.now;
  return oncePerAccount(async (accountId) => {
    let saved: { tokens: XTokens; version: number };
    try {
      saved = await loadTokens(store, key, accountId, 'X', isXTokens);
    } catch (e) {
      if (e instanceof GraphError) throw reconnect(e.message); // none saved, unreadable or incomplete
      throw e; // the database did not answer: try again later
    }
    let t = saved.tokens;
    if (!xNeedsRenewal(t, now())) return { userId: t.userId, username: t.username, accessToken: t.accessToken };

    const a = await app();
    let fresh: XTokens | null = null;
    if (a) {
      try {
        fresh = await refreshXToken(t, { app: a, ...(opts.fetch ? { fetch: opts.fetch } : {}), now });
      } catch (e) {
        if (e instanceof XAuthError && (e.status === 400 || e.status === 401)) throw reconnect('X no longer accepts the saved sign-in.');
        opts.log?.(`x token for ${accountId} was not renewed this run`);
      }
    }
    if (fresh) {
      // The old refresh token is spent now, so a failed save is tried again before giving up on it.
      const box = seal(key, JSON.stringify(fresh), accountId);
      for (let attempt = 1; ; attempt++) {
        try {
          if (!(await store.save(accountId, box, saved.version))) opts.log?.(`x token for ${accountId} was replaced while this run renewed it`);
          break;
        } catch {
          if (attempt < 3) continue;
          opts.log?.(`x token for ${accountId} was renewed but not saved; it may need connecting again`);
          break;
        }
      }
      t = fresh;
    } else if (t.expiresAt <= now()) {
      if (!a) throw reconnect('X sign-in is not set up on this site.');
      throw new Error('X sign-in could not be renewed just now'); // a blip: tried again on a later run
    }
    return { userId: t.userId, username: t.username, accessToken: t.accessToken };
  });
}
