import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PinterestConnector, type PinterestTokens, type TargetInput } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { pinterestSessions } from './pinterest-sessions';
import { open, seal } from './token-box';

const NOW = Date.UTC(2026, 11, 14, 15, 0);
const DAY = 86_400_000;
const key = randomBytes(32);
const APP = { appId: '1234567', appSecret: 'test-secret-not-real' };

function setup(tokens: Partial<PinterestTokens> = {}, token: { status: number; body: unknown } = { status: 200, body: { access_token: 'pina_new', refresh_token: 'pinr_new', expires_in: 2_592_000, refresh_token_expires_in: 5_184_000 } }) {
  const full: PinterestTokens = { username: 'pinehillpottery', accessToken: 'pina_old', refreshToken: 'pinr_old', expiresAt: NOW + 28 * DAY, refreshExpiresAt: NOW + 58 * DAY, scope: '', ...tokens };
  let row: { ciphertext: string; version: number } | null = { ciphertext: seal(key, JSON.stringify(full), 'acct-1'), version: 1 };
  const calls: { url: string; init?: RequestInit }[] = [];
  const store: SecretStore = {
    load: async () => row,
    save: async (_id, ciphertext, expect) => {
      if (!row || row.version !== expect) return false;
      row = { ciphertext, version: row.version + 1 };
      return true;
    },
  };
  const http = async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init ? { init } : {}) });
    if (url.endsWith('/oauth/token')) return new Response(JSON.stringify(token.body), { status: token.status });
    if (url.endsWith('/v5/pins')) return new Response(JSON.stringify({ id: '9001' }), { status: 201 });
    return new Response('{}', { status: 404 });
  };
  const sessions = pinterestSessions(store, key, async () => APP, { fetch: http, now: () => NOW });
  return { sessions, calls, http, stored: () => (row ? JSON.parse(open(key, row.ciphertext, 'acct-1')) as PinterestTokens : null), drop: () => { row = null; } };
}

describe('Pinterest sessions', () => {
  it('hands out a recent token without calling Pinterest', async () => {
    const t = setup();
    expect(await t.sessions('acct-1')).toEqual({ accessToken: 'pina_old' });
    expect(t.calls).toHaveLength(0);
  });

  it('renews a token older than 5 days and saves both new tokens', async () => {
    const t = setup({ expiresAt: NOW + 20 * DAY });
    expect(await t.sessions('acct-1')).toEqual({ accessToken: 'pina_new' });
    expect(t.stored()).toMatchObject({ accessToken: 'pina_new', refreshToken: 'pinr_new', expiresAt: NOW + 30 * DAY, refreshExpiresAt: NOW + 60 * DAY });
  });

  it('asks for a reconnect when Pinterest refuses the refresh token, or the sign-in is gone or ran out', async () => {
    await expect(setup({ expiresAt: NOW + 20 * DAY }, { status: 400, body: { code: 1, message: 'invalid grant' } }).sessions('acct-1'))
      .rejects.toMatchObject({ kind: 'auth' });
    await expect(setup({ expiresAt: NOW - 1, refreshExpiresAt: NOW - 1 }, { status: 503, body: {} }).sessions('acct-1')).rejects.toMatchObject({ kind: 'auth' });
    // An expired access token with a live refresh token and Pinterest down: tried again later, no reconnect.
    await expect(setup({ expiresAt: NOW - 1 }, { status: 503, body: {} }).sessions('acct-1')).rejects.toMatchObject({ kind: 'server' });
    const missing = setup();
    missing.drop();
    await expect(missing.sessions('acct-1')).rejects.toMatchObject({ kind: 'auth' });
  });

  it('keeps posting with a still-valid token when Pinterest has an outage or is rate limiting', async () => {
    expect(await setup({ expiresAt: NOW + 20 * DAY }, { status: 503, body: {} }).sessions('acct-1')).toEqual({ accessToken: 'pina_old' });
    expect(await setup({ expiresAt: NOW + 20 * DAY }, { status: 429, body: { code: 8, message: 'slow down' } }).sessions('acct-1')).toEqual({ accessToken: 'pina_old' });
  });

  it('keeps the old refresh token when a renewal does not hand out a new one', async () => {
    const t = setup({ expiresAt: NOW + 20 * DAY }, { status: 200, body: { access_token: 'pina_new', expires_in: 2_592_000 } });
    expect(await t.sessions('acct-1')).toEqual({ accessToken: 'pina_new' });
    expect(t.stored()).toMatchObject({ accessToken: 'pina_new', refreshToken: 'pinr_old', refreshExpiresAt: NOW + 58 * DAY });
  });

  it('end to end: the connector posts a Pin with the saved token', async () => {
    const t = setup();
    const conn = new PinterestConnector({ sessions: t.sessions, fetch: t.http });
    const target: TargetInput = {
      targetId: 't', accountId: 'acct-1', postType: 'pin', caption: 'Kiln day', disclosure: {}, scheduledAt: new Date(NOW).toISOString(),
      overrides: { boardId: '111', consentGiven: true }, media: [{ assetId: 'p', specKey: 'original', url: 'https://storage.example.test/p.jpg', mime: 'image/jpeg', width: 1000, height: 1500, bytes: 1 }],
    };
    expect(conn.validate(target)).toEqual([]);
    expect(await conn.publish({ accountId: 'acct-1', accessToken: async () => '' }, target)).toMatchObject({ ok: true, platformPostId: '9001' });
    expect((t.calls[0]!.init!.headers as Record<string, string>).authorization).toBe('Bearer pina_old');
  });
});
