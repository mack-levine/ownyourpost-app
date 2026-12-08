import { refreshTikTokToken, TikTokAuthError, type Fetch, type TikTokSession, type TikTokSessionProvider, type TikTokTokens } from '@sentstamp/connectors';
import type { SecretStore } from '@/lib/bluesky-sessions';
import { open, seal } from '@/lib/token-box';

const needsReconnect = (why: string) => new TikTokAuthError('access_token_invalid', why);

export const isTikTokTokens = (v: unknown): v is TikTokTokens => {
  const t = v as Partial<TikTokTokens> | null;
  return !!t && [t.openId, t.accessToken, t.refreshToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.expiresAt === 'number' && typeof t.refreshExpiresAt === 'number';
};

export function tiktokSessions(
  store: SecretStore, key: Buffer, opts: { fetch?: Fetch; now?: () => number; log?: (msg: string) => void } = {},
): TikTokSessionProvider {
  const sessions = new Map<string, Promise<TikTokSession>>();
  const now = opts.now ?? Date.now;

  async function build(accountId: string): Promise<TikTokSession> {
    const row = await store.load(accountId);
    if (!row) throw needsReconnect('This account has no saved TikTok sign-in.');
    let tokens: unknown;
    try {
      tokens = JSON.parse(open(key, row.ciphertext, accountId));
    } catch {
      throw needsReconnect('The saved TikTok sign-in could not be read.');
    }
    if (!isTikTokTokens(tokens)) throw needsReconnect('The saved TikTok sign-in is incomplete.');
    let current: TikTokTokens = tokens;
    if (current.refreshExpiresAt <= now()) throw needsReconnect('The saved TikTok sign-in has run out.');

    const clientKey = process.env.TIKTOK_CLIENT_KEY;
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
    if (current.expiresAt - now() < 5 * 60_000 && clientKey && clientSecret) {
      try {
        const fresh = await refreshTikTokToken(current, { clientKey, clientSecret, ...(opts.fetch ? { fetch: opts.fetch } : {}), now });
        if (!(await store.save(accountId, seal(key, JSON.stringify(fresh), accountId), row.version))) {
          opts.log?.(`tiktok token for ${accountId} was replaced while this run renewed it`);
        }
        current = fresh;
      } catch (e) {
        if (e instanceof TikTokAuthError) throw e;
        opts.log?.(`tiktok token for ${accountId} was not renewed this run`);
        if (current.expiresAt <= now()) throw needsReconnect('The saved TikTok sign-in has run out.');
      }
    } else if (current.expiresAt <= now()) {
      throw needsReconnect('The saved TikTok sign-in has run out.');
    }
    return { openId: current.openId, accessToken: current.accessToken };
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
