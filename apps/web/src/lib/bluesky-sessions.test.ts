// Stored Bluesky sign-ins: read once per run, saved back when Bluesky rotates them, and a clear
// "reconnect" error when they can't be used.
import { randomBytes } from 'node:crypto';
import { BlueskyConnector, FAKE_PDS, FakePds, loginWithAppPassword, XrpcError, type AppPasswordTokens } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { blueskySessions, type SecretStore } from './bluesky-sessions';
import { open, seal } from './token-box';

const key = randomBytes(32);
const ACCOUNT = 'acct-1';

async function setup() {
  const pds = new FakePds();
  const tokens = await loginWithAppPassword('pinehillpottery.bsky.social', 'app-pass-test', { service: FAKE_PDS, fetch: pds.fetch });
  const rows = new Map<string, { ciphertext: string; version: number }>([[ACCOUNT, { ciphertext: seal(key, JSON.stringify(tokens), ACCOUNT), version: 1 }]]);
  let loads = 0;
  const store: SecretStore = {
    load: async (id) => { loads++; return rows.get(id) ?? null; },
    save: async (id, ciphertext, expect) => {
      const row = rows.get(id);
      if (!row || row.version !== expect) return false;
      rows.set(id, { ciphertext, version: expect + 1 });
      return true;
    },
  };
  const stored = () => JSON.parse(open(key, rows.get(ACCOUNT)!.ciphertext, ACCOUNT)) as AppPasswordTokens;
  return { pds, rows, store, stored, tokens, loads: () => loads };
}

const post = (pds: FakePds, sessions: ReturnType<typeof blueskySessions>, caption: string) =>
  new BlueskyConnector({ sessions, fetch: pds.fetch }).publish(
    { accountId: ACCOUNT, accessToken: async () => '' },
    { targetId: 't1', accountId: ACCOUNT, postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: '2026-11-10T17:08:00.000Z' },
    `key-${caption}`,
  );

describe('blueskySessions', () => {
  it('posts with the stored sign-in and reads it only once per run', async () => {
    const w = await setup();
    const sessions = blueskySessions(w.store, key, { fetch: w.pds.fetch });
    expect(await post(w.pds, sessions, 'one')).toMatchObject({ ok: true });
    expect(await post(w.pds, sessions, 'two')).toMatchObject({ ok: true });
    expect(w.pds.records.size).toBe(2);
    expect(w.loads()).toBe(1);
    expect(w.rows.get(ACCOUNT)!.version).toBe(1);
  });

  it('saves the new tokens when Bluesky rotates them, so the next run can sign in', async () => {
    const w = await setup();
    w.pds.expireAccessToken = true;
    expect(await post(w.pds, blueskySessions(w.store, key, { fetch: w.pds.fetch }), 'after expiry')).toMatchObject({ ok: true });
    expect(w.rows.get(ACCOUNT)!.version).toBe(2);
    expect(w.stored().refreshJwt).toBe(w.pds.refreshJwt);
    expect(w.stored().refreshJwt).not.toBe(w.tokens.refreshJwt);

    // A later run starts from what was saved.
    w.pds.expireAccessToken = true;
    expect(await post(w.pds, blueskySessions(w.store, key, { fetch: w.pds.fetch }), 'next run')).toMatchObject({ ok: true });
    expect(w.rows.get(ACCOUNT)!.version).toBe(3);
  });

  it('asks for a reconnect when nothing is stored, the record is unreadable, or the refresh is refused', async () => {
    const w = await setup();
    const reconnect = { ok: false, error: { code: 'bluesky.token_expired', affectsAccount: true, mayHavePublished: false } };

    w.pds.expireAccessToken = true;
    w.pds.refreshFails = true;
    expect(await post(w.pds, blueskySessions(w.store, key, { fetch: w.pds.fetch }), 'refused')).toMatchObject(reconnect);

    expect(await post(w.pds, blueskySessions(w.store, randomBytes(32), { fetch: w.pds.fetch }), 'wrong key')).toMatchObject(reconnect);

    w.rows.delete(ACCOUNT);
    const sessions = blueskySessions(w.store, key, { fetch: w.pds.fetch });
    expect(await post(w.pds, sessions, 'nothing stored')).toMatchObject(reconnect);
    await expect(sessions(ACCOUNT)).rejects.toBeInstanceOf(XrpcError);
    expect(w.pds.records.size).toBe(0);
  });

  it('keeps going when another run saved newer tokens first', async () => {
    const w = await setup();
    const logs: string[] = [];
    const sessions = blueskySessions({ ...w.store, save: async () => false }, key, { fetch: w.pds.fetch, log: (m) => logs.push(m) });
    w.pds.expireAccessToken = true;
    expect(await post(w.pds, sessions, 'raced')).toMatchObject({ ok: true });
    expect(logs).toHaveLength(1);
    expect(w.rows.get(ACCOUNT)!.version).toBe(1);
  });
});
