import { refreshYouTubeToken, YouTubeAuthError, type Fetch, type YouTubeSession, type YouTubeSessionProvider, type YouTubeTokens } from '@sentstamp/connectors';
import type { SecretStore } from '@/lib/bluesky-sessions';
import { open, seal } from '@/lib/token-box';

const needsReconnect = (why: string) => new YouTubeAuthError('expired', why);

export const isYouTubeTokens = (v: unknown): v is YouTubeTokens => {
  const t = v as Partial<YouTubeTokens> | null;
  return !!t && [t.channelId, t.accessToken, t.refreshToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.expiresAt === 'number';
};

/**
 * The sealed Google sign-in for each YouTube account, with a fresh access token (they last about an hour).
 * `app` gives Own Your Post's Google client ID and secret (platform_apps 'youtube'), read once per run.
 */
export function youtubeSessions(
  store: SecretStore, key: Buffer, app: () => Promise<{ appId: string; appSecret: string } | null>,
  opts: { fetch?: Fetch; now?: () => number; log?: (msg: string) => void } = {},
): YouTubeSessionProvider {
  const sessions = new Map<string, Promise<YouTubeSession>>();
  const now = opts.now ?? Date.now;
  let client: Promise<{ appId: string; appSecret: string } | null> | undefined;

  async function build(accountId: string): Promise<YouTubeSession> {
    const row = await store.load(accountId);
    if (!row) throw needsReconnect('This account has no saved YouTube sign-in.');
    let tokens: unknown;
    try {
      tokens = JSON.parse(open(key, row.ciphertext, accountId));
    } catch {
      throw needsReconnect('The saved YouTube sign-in could not be read.');
    }
    if (!isYouTubeTokens(tokens)) throw needsReconnect('The saved YouTube sign-in is incomplete.');
    if (tokens.expiresAt - now() > 5 * 60_000) return { accessToken: tokens.accessToken };

    client ??= app();
    const c = await client;
    if (!c) throw new YouTubeAuthError('not_set_up', 'YouTube posting is not set up on this site.');
    // invalid_grant (revoked, unused for six months, or seven days old while the consent screen is in
    // Testing) is thrown as it is, and means connecting again.
    const fresh = await refreshYouTubeToken(tokens, { clientId: c.appId, clientSecret: c.appSecret, ...(opts.fetch ? { fetch: opts.fetch } : {}), now });
    if (!(await store.save(accountId, seal(key, JSON.stringify(fresh), accountId), row.version))) {
      opts.log?.(`youtube token for ${accountId} was replaced while this run renewed it`);
    }
    return { accessToken: fresh.accessToken };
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
