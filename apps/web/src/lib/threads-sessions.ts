// Live Threads tokens for the publishing engine (lib/token-sessions.ts).
import { renewThreadsToken, threadsNeedsRenewal, type ThreadsSessionProvider, type ThreadsTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { renewingSessions, type SessionOptions } from './token-sessions';

export const isThreadsTokens = (v: unknown): v is ThreadsTokens => {
  const t = v as Partial<ThreadsTokens> | null;
  return !!t && [t.userId, t.username, t.accessToken].every((x) => typeof x === 'string' && x.length > 0)
    && typeof t.expiresAt === 'number' && typeof t.obtainedAt === 'number';
};

export const threadsSessions = (store: SecretStore, key: Buffer, opts: SessionOptions = {}): ThreadsSessionProvider =>
  renewingSessions(store, key, opts, { label: 'Threads', isTokens: isThreadsTokens, needsRenewal: threadsNeedsRenewal, renew: renewThreadsToken });
