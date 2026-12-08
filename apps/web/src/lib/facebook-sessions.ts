// Live Facebook Page tokens for the publishing engine. A Page's token has no expiration date, so there is
// nothing to renew; when Facebook stops accepting it, the account asks to be connected again.
import type { FacebookPageTokens, FacebookSessionProvider } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { loadTokens, oncePerAccount } from './token-sessions';

export const isFacebookPageTokens = (v: unknown): v is FacebookPageTokens => {
  const t = v as Partial<FacebookPageTokens> | null;
  return !!t && [t.pageId, t.userId, t.accessToken].every((x) => typeof x === 'string' && x.length > 0);
};

export const facebookSessions = (store: SecretStore, key: Buffer): FacebookSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Facebook', isFacebookPageTokens);
    return { pageId: tokens.pageId, accessToken: tokens.accessToken };
  });
