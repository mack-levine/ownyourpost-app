import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError, linkedinError, type LinkedInTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { seal } from './token-box';
import { linkedinSessions } from './linkedin-sessions';

const NOW = Date.UTC(2026, 11, 16, 15, 0);
const key = randomBytes(32);

function setup(tokens: Partial<LinkedInTokens> | null = {}) {
  const full: LinkedInTokens = { personId: '782bbtaQ', name: 'Pat Potter', accessToken: 'AQV-access', expiresAt: NOW + 30 * 86_400_000, scope: 'openid,profile,w_member_social', ...tokens };
  const row = tokens === null ? null : { ciphertext: seal(key, JSON.stringify(full), 'acct-1'), version: 1 };
  const store: SecretStore = { load: async () => row, save: async () => true };
  return linkedinSessions(store, key, { now: () => NOW });
}

describe('LinkedIn sessions', () => {
  it('hands out the saved token while it has time left', async () => {
    expect(await setup()('acct-1')).toEqual({ personId: '782bbtaQ', accessToken: 'AQV-access' });
  });

  it('asks the owner to connect again once the 60 days are up, or when nothing usable is saved', async () => {
    for (const s of [setup({ expiresAt: NOW - 1 }), setup(null), setup({ personId: '../me' })]) {
      const e = await s('acct-1').catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(linkedinError(e, 'prepare')).toMatchObject({ code: 'linkedin.token_expired', affectsAccount: true, mayHavePublished: false });
    }
  });
});
