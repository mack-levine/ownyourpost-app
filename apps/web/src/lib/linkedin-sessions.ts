// Live LinkedIn tokens for the publishing engine. Read once per run. LinkedIn gives self-serve apps no refresh
// token, so nothing is renewed here: a token past its 60 days means the owner connects again.
import { ApiError, GraphError, type LinkedInSessionProvider, type LinkedInTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { loadTokens, oncePerAccount, type SessionOptions } from './token-sessions';

// The LinkedIn connector turns this into "LinkedIn no longer accepts Own Your Post's saved connection. Connect it again."
const reconnect = (why: string) => new ApiError(401, 'reconnect', why, 'auth');

export const isLinkedInTokens = (v: unknown): v is LinkedInTokens => {
  const t = v as Partial<LinkedInTokens> | null;
  return !!t && typeof t.personId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(t.personId)
    && typeof t.accessToken === 'string' && t.accessToken.length > 0 && typeof t.expiresAt === 'number';
};

export function linkedinSessions(store: SecretStore, key: Buffer, opts: SessionOptions = {}): LinkedInSessionProvider {
  const now = opts.now ?? Date.now;
  return oncePerAccount(async (accountId) => {
    let t: LinkedInTokens;
    try {
      t = (await loadTokens(store, key, accountId, 'LinkedIn', isLinkedInTokens)).tokens;
    } catch (e) {
      if (e instanceof GraphError) throw reconnect(e.message); // none saved, unreadable or incomplete
      throw e; // the database did not answer: try again later
    }
    if (t.expiresAt <= now()) throw reconnect('The LinkedIn sign-in has passed its 60 days.');
    return { personId: t.personId, accessToken: t.accessToken };
  });
}
