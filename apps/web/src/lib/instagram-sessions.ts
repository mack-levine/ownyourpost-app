// Live Instagram tokens for the publishing engine. Unified login gives a token with no end date, so there is
// nothing to renew: a token Meta stops accepting comes back as a reconnect from the connector's error catalog.
import { isInstagramTokens, type InstagramSessionProvider } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { loadTokens, oncePerAccount, type SessionOptions } from './token-sessions';

export { isInstagramTokens };

export const instagramSessions = (store: SecretStore, key: Buffer, _opts: SessionOptions = {}): InstagramSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Instagram', isInstagramTokens);
    return { userId: tokens.userId, accessToken: tokens.accessToken };
  });
