// The Instagram token a native reply is sent with, looked up by the professional account id the comment webhook
// named. Several businesses may have connected the same Instagram account; any live, saved sign-in for exactly that
// account will do. A sign-in saved for a different account is never used, even if a row points at it.
import type { SecretStore } from '../bluesky-sessions';
import { instagramSessions } from '../instagram-sessions';

export interface AccountsByInstagramId { (instagramId: string): Promise<string[]> }

export function replyTokens(accounts: AccountsByInstagramId, store: SecretStore, key: Buffer): (instagramId: string) => Promise<string> {
  const sessions = instagramSessions(store, key);
  return async (instagramId) => {
    for (const accountId of await accounts(instagramId)) {
      try {
        const s = await sessions(accountId);
        if (s.userId === instagramId) return s.accessToken;
      } catch {
        // That business needs to connect again; try the next one.
      }
    }
    throw new Error('No saved Instagram sign-in for this account. Connect it again in Own Your Post.');
  };
}
