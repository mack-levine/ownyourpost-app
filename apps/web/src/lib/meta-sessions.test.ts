import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeInstagram, GraphError, type InstagramTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { facebookSessions } from './facebook-sessions';
import { instagramSessions } from './instagram-sessions';
import { open, seal } from './token-box';

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const DAY = 86_400_000;
const key = randomBytes(32);

function storeOf(value: unknown, account = 'acct-1') {
  let row: { ciphertext: string; version: number } | null = value === null ? null : { ciphertext: seal(key, JSON.stringify(value), account), version: 1 };
  const store: SecretStore = {
    load: async () => row,
    save: async (_id, ciphertext, expect) => {
      if (!row || row.version !== expect) return false;
      row = { ciphertext, version: row.version + 1 };
      return true;
    },
  };
  return { store, stored: () => JSON.parse(open(key, row!.ciphertext, account)) as Record<string, unknown> };
}

describe('Instagram sessions', () => {
  const tokens = (api: FakeInstagram, extra: Partial<InstagramTokens> = {}): InstagramTokens =>
    ({ via: 'unified', userId: api.userId, username: api.username, accessToken: 'ig-long-1', obtainedAt: NOW - 400 * DAY, ...extra });

  it('hands out the saved token as it is, however old, without calling Meta', async () => {
    const api = new FakeInstagram(undefined, undefined, () => NOW);
    expect(await instagramSessions(storeOf(tokens(api)).store, key, { fetch: api.fetch, now: () => NOW })('acct-1')).toEqual({ userId: api.userId, accessToken: 'ig-long-1' });
    expect(api.calls).toHaveLength(0);
  });

  it('asks for reconnecting when there is nothing usable, including a record from the old Instagram Login', async () => {
    const api = new FakeInstagram(undefined, undefined, () => NOW);
    const old = { userId: api.userId, username: api.username, accessToken: 'ig-long-1', obtainedAt: NOW - DAY, expiresAt: NOW + 59 * DAY };
    for (const v of [null, { userId: '1' }, old]) {
      const e = await instagramSessions(storeOf(v).store, key, { now: () => NOW })('acct-1').catch((x: unknown) => x);
      expect(e).toBeInstanceOf(GraphError);
      expect((e as GraphError).code).toBe(190);
    }
    const other = storeOf(tokens(api), 'someone-else');
    await expect(instagramSessions(other.store, key, { now: () => NOW })('acct-1')).rejects.toThrow(/could not be read/);
  });
});

describe('Facebook sessions', () => {
  it('hands out the Page’s token, and asks for reconnecting when it is missing', async () => {
    const t = { pageId: '61', pageName: 'Pine Hill', userId: '9', accessToken: 'page-1', obtainedAt: NOW };
    expect(await facebookSessions(storeOf(t).store, key)('acct-1')).toEqual({ pageId: '61', accessToken: 'page-1' });
    await expect(facebookSessions(storeOf({ ...t, accessToken: '' }).store, key)('acct-1')).rejects.toThrow(/incomplete/);
  });
});
