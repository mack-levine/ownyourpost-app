// Live Bluesky sessions for the publishing engine, from the encrypted tokens in account_secrets.
// Tokens are read once per run and saved back whenever Bluesky hands out new ones.
import { appPasswordSession, XrpcError, type AppPasswordTokens, type BlueskySession, type Fetch, type SessionProvider } from '@sentstamp/connectors';
import { open, seal } from './token-box';

export interface SecretStore {
  load(accountId: string): Promise<{ ciphertext: string; version: number } | null>;
  /** Saves only if the stored version is still `expectVersion`. */
  save(accountId: string, ciphertext: string, expectVersion: number): Promise<boolean>;
}

// The connector's error catalog turns this into "Bluesky disconnected this account. Reconnect it."
const needsReconnect = (why: string) => new XrpcError(401, 'AuthRequired', why, new Headers());

const isTokens = (v: unknown): v is AppPasswordTokens => {
  const t = v as Partial<AppPasswordTokens> | null;
  return !!t && [t.did, t.handle, t.pdsUrl, t.accessJwt, t.refreshJwt].every((x) => typeof x === 'string' && x.length > 0);
};

export function blueskySessions(store: SecretStore, key: Buffer, opts: { fetch?: Fetch; log?: (msg: string) => void } = {}): SessionProvider {
  const sessions = new Map<string, Promise<BlueskySession>>();

  async function build(accountId: string): Promise<BlueskySession> {
    const row = await store.load(accountId);
    if (!row) throw needsReconnect('This account has no saved Bluesky sign-in.');
    let tokens: unknown;
    try {
      tokens = JSON.parse(open(key, row.ciphertext, accountId));
    } catch {
      throw needsReconnect('The saved Bluesky sign-in could not be read.');
    }
    if (!isTokens(tokens)) throw needsReconnect('The saved Bluesky sign-in is incomplete.');
    let version = row.version;
    return appPasswordSession(tokens, {
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      onRefresh: async (fresh) => {
        // Bluesky's refresh tokens are single-use: losing this write means the next run can't sign in.
        const sealed = seal(key, JSON.stringify(fresh), accountId);
        for (let attempt = 1; ; attempt++) {
          try {
            if (await store.save(accountId, sealed, version)) version += 1;
            else opts.log?.(`bluesky tokens for ${accountId} were replaced while this run held them`);
            return;
          } catch (e) {
            if (attempt >= 3) throw e;
          }
        }
      },
    });
  }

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
