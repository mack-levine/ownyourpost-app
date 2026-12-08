// Live tokens for the publishing engine, from the encrypted record in account_secrets. Read once per run. A
// token into its last stretch is renewed and saved back. Shared by the platforms whose token is one string
// with an end date (Threads and Instagram), and in part by Facebook Pages, whose token has none.
import { GraphError, type Fetch } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { open, seal } from './token-box';

export interface SessionOptions { fetch?: Fetch; now?: () => number; log?: (msg: string) => void }

// The connector's error catalog turns this into "<Platform> disconnected this account. Connect it again."
export const needsReconnect = (why: string) => new GraphError(401, 190, null, 'OAuthException', why, false, new Headers());

/** The saved sign-in, unsealed and checked. Throws needsReconnect when there is none that can be used. */
export async function loadTokens<T>(store: SecretStore, key: Buffer, accountId: string, label: string, isTokens: (v: unknown) => v is T): Promise<{ tokens: T; version: number }> {
  const row = await store.load(accountId);
  if (!row) throw needsReconnect(`This account has no saved ${label} sign-in.`);
  let tokens: unknown;
  try {
    tokens = JSON.parse(open(key, row.ciphertext, accountId));
  } catch {
    throw needsReconnect(`The saved ${label} sign-in could not be read.`);
  }
  if (!isTokens(tokens)) throw needsReconnect(`The saved ${label} sign-in is incomplete.`);
  return { tokens, version: row.version };
}

/** One read per account per run; a failed one is tried again. */
export function oncePerAccount<S>(build: (accountId: string) => Promise<S>): (accountId: string) => Promise<S> {
  const sessions = new Map<string, Promise<S>>();
  return (accountId) => {
    let s = sessions.get(accountId);
    if (!s) {
      s = build(accountId);
      sessions.set(accountId, s);
      s.catch(() => sessions.delete(accountId));
    }
    return s;
  };
}

interface Renewable { userId: string; accessToken: string; expiresAt: number }

export function renewingSessions<T extends Renewable>(
  store: SecretStore, key: Buffer, opts: SessionOptions,
  how: { label: string; isTokens: (v: unknown) => v is T; needsRenewal: (t: T, now: number) => boolean; renew: (t: T, o: { fetch?: Fetch; now?: () => number }) => Promise<T> },
): (accountId: string) => Promise<{ userId: string; accessToken: string }> {
  const now = opts.now ?? Date.now;
  return oncePerAccount(async (accountId) => {
    const saved = await loadTokens(store, key, accountId, how.label, how.isTokens);
    let tokens = saved.tokens;
    if (tokens.expiresAt <= now()) throw needsReconnect(`The saved ${how.label} sign-in has run out.`);

    if (how.needsRenewal(tokens, now())) {
      try {
        const fresh = await how.renew(tokens, { ...(opts.fetch ? { fetch: opts.fetch } : {}), now });
        // Renewing does not cancel the old token, so losing this write (another run saved first) costs nothing.
        if (!(await store.save(accountId, seal(key, JSON.stringify(fresh), accountId), saved.version))) {
          opts.log?.(`${how.label.toLowerCase()} token for ${accountId} was replaced while this run renewed it`);
        }
        tokens = fresh;
      } catch (e) {
        // The platform says the token is no good: reconnect. Anything else (a network blip): post with the
        // token we have, which is still inside its 60 days, and renew on a later run.
        if (e instanceof GraphError && (e.code === 190 || e.status === 401)) throw e;
        opts.log?.(`${how.label.toLowerCase()} token for ${accountId} was not renewed this run`);
      }
    }
    return { userId: tokens.userId, accessToken: tokens.accessToken };
  });
}
