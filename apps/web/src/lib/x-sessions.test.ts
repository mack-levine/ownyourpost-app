import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError, xError, type XTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { open, seal } from './token-box';
import { xSessions } from './x-sessions';

const NOW = Date.UTC(2026, 11, 14, 15, 0);
const key = randomBytes(32);
const APP = { clientId: 'client-abc', clientSecret: 'secret-xyz' };

function setup(tokens: Partial<XTokens> = {}, answer: () => Response = () => Response.json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 7200 })) {
  const full: XTokens = { userId: '15', username: 'pinehillpottery', accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: NOW + 3_600_000, scope: '', ...tokens };
  let row: { ciphertext: string; version: number } | null = { ciphertext: seal(key, JSON.stringify(full), 'acct-1'), version: 1 };
  const calls: string[] = [];
  let failing = 0;
  const store: SecretStore = {
    load: async () => row,
    save: async (_id, ciphertext, expect) => {
      if (failing-- > 0) throw new Error('database did not answer');
      if (!row || row.version !== expect) return false;
      row = { ciphertext, version: row.version + 1 };
      return true;
    },
  };
  const fetch = async (url: string, init?: RequestInit) => { calls.push(`${url} ${String(init?.body)}`); return answer(); };
  const sessions = xSessions(store, key, async () => APP, { fetch, now: () => NOW });
  return { sessions, calls, stored: () => (row ? JSON.parse(open(key, row.ciphertext, 'acct-1')) as XTokens : null), drop: () => { row = null; }, failSaves: (n: number) => { failing = n; } };
}

describe('X sessions', () => {
  it('hands out the saved token without calling X while it has time left', async () => {
    const t = setup();
    expect(await t.sessions('acct-1')).toEqual({ userId: '15', username: 'pinehillpottery', accessToken: 'access-1' });
    expect(t.calls).toEqual([]);
  });

  it('renews a token in its last ten minutes and saves the new refresh token at once', async () => {
    const t = setup({ expiresAt: NOW + 5 * 60_000 });
    expect(await t.sessions('acct-1')).toMatchObject({ accessToken: 'access-2' });
    expect(t.calls).toEqual(['https://api.x.com/2/oauth2/token grant_type=refresh_token&refresh_token=refresh-1']);
    expect(t.stored()).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: NOW + 7_200_000 });
  });

  it('tries the save again when the database fails once, because the old refresh token is spent', async () => {
    const t = setup({ expiresAt: NOW + 5 * 60_000 });
    t.failSaves(1);
    expect(await t.sessions('acct-1')).toMatchObject({ accessToken: 'access-2' });
    expect(t.stored()).toMatchObject({ refreshToken: 'refresh-2' });
  });

  it('asks for a reconnect when X refuses the refresh token, or nothing is saved', async () => {
    const t = setup({ expiresAt: NOW - 1 }, () => Response.json({ error: 'invalid_request' }, { status: 400 }));
    const e = await t.sessions('acct-1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(xError(e, 'prepare')).toMatchObject({ code: 'x.token_expired', affectsAccount: true });
    const gone = setup();
    gone.drop();
    expect(xError(await gone.sessions('acct-1').catch((x: unknown) => x), 'prepare')).toMatchObject({ code: 'x.token_expired' });
  });

  it('posts with the old token through a blip, and waits when it has run out', async () => {
    const blip = setup({ expiresAt: NOW + 60_000 }, () => { throw new TypeError('fetch failed'); });
    expect(await blip.sessions('acct-1')).toMatchObject({ accessToken: 'access-1' });
    const out = setup({ expiresAt: NOW - 1 }, () => { throw new TypeError('fetch failed'); });
    expect(xError(await out.sessions('acct-1').catch((x: unknown) => x), 'prepare')).toMatchObject({ class: 'retryable', code: 'x.network' });
  });
});
