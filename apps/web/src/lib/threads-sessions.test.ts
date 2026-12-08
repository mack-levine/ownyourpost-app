import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeThreads, GraphError, type ThreadsTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { threadsSessions } from './threads-sessions';
import { open, seal } from './token-box';

const NOW = Date.UTC(2026, 10, 10, 15, 0);
const DAY = 86_400_000;
const key = randomBytes(32);

function setup(tokens: Partial<ThreadsTokens> = {}, raw?: string) {
  const api = new FakeThreads(undefined, undefined, () => NOW);
  const full: ThreadsTokens = { userId: api.userId, username: api.username, accessToken: 'long-1', obtainedAt: NOW - 2 * DAY, expiresAt: NOW + 58 * DAY, ...tokens };
  let row: { ciphertext: string; version: number } | null = { ciphertext: raw ?? seal(key, JSON.stringify(full), 'acct-1'), version: 1 };
  const logs: string[] = [];
  let saveWins = true;
  const store: SecretStore = {
    load: async () => row,
    save: async (_id, ciphertext, expect) => {
      if (!saveWins || !row || row.version !== expect) return false;
      row = { ciphertext, version: row.version + 1 };
      return true;
    },
  };
  const sessions = threadsSessions(store, key, { fetch: api.fetch, now: () => NOW, log: (m) => logs.push(m) });
  return {
    api, sessions, logs,
    stored: () => (row ? JSON.parse(open(key, row.ciphertext, 'acct-1')) as ThreadsTokens : null),
    version: () => row?.version,
    drop: () => { row = null; },
    loseSave: () => { saveWins = false; },
  };
}

describe('Threads sessions', () => {
  it('hands out the saved token without calling Threads when it has plenty of time left', async () => {
    const t = setup();
    expect(await t.sessions('acct-1')).toEqual({ userId: t.api.userId, accessToken: 'long-1' });
    expect(t.api.calls).toHaveLength(0);
    expect(t.version()).toBe(1);
  });

  it('renews a token in its last stretch and saves the new one', async () => {
    const t = setup({ obtainedAt: NOW - 30 * DAY, expiresAt: NOW + 30 * DAY });
    const s = await t.sessions('acct-1');
    expect(s.accessToken).toBe(t.api.token);
    expect(s.accessToken).not.toBe('long-1');
    expect(t.stored()).toMatchObject({ accessToken: t.api.token, obtainedAt: NOW, expiresAt: NOW + 60 * DAY });
    expect(t.version()).toBe(2);
    await t.sessions('acct-1');
    expect(t.api.calls.filter((c) => c.step === 'renew')).toHaveLength(1);
  });

  it('keeps posting with the current token when renewal hits a blip, or when another run saved first', async () => {
    const a = setup({ obtainedAt: NOW - 30 * DAY, expiresAt: NOW + 30 * DAY });
    a.api.fail('renew', { status: 0, throw: true });
    expect(await a.sessions('acct-1')).toEqual({ userId: a.api.userId, accessToken: 'long-1' });
    expect(a.logs.join(' ')).toMatch(/not renewed/);

    const b = setup({ obtainedAt: NOW - 30 * DAY, expiresAt: NOW + 30 * DAY });
    b.loseSave();
    expect((await b.sessions('acct-1')).accessToken).toBe(b.api.token);
    expect(b.logs.join(' ')).toMatch(/replaced/);
  });

  it('asks for a reconnect when the token is refused, has run out, is missing or unreadable', async () => {
    const refused = setup({ accessToken: 'revoked', obtainedAt: NOW - 30 * DAY, expiresAt: NOW + 30 * DAY });
    await expect(refused.sessions('acct-1')).rejects.toMatchObject({ code: 190 });
    const expired = setup({ expiresAt: NOW - 1 });
    await expect(expired.sessions('acct-1')).rejects.toBeInstanceOf(GraphError);
    const missing = setup();
    missing.drop();
    await expect(missing.sessions('acct-1')).rejects.toMatchObject({ code: 190 });
    const otherAccount = setup({}, seal(key, JSON.stringify({ userId: '1', username: 'x', accessToken: 't', obtainedAt: 1, expiresAt: NOW + DAY }), 'acct-2'));
    await expect(otherAccount.sessions('acct-1')).rejects.toMatchObject({ code: 190 });
    const incomplete = setup({}, seal(key, JSON.stringify({ userId: '1' }), 'acct-1'));
    await expect(incomplete.sessions('acct-1')).rejects.toMatchObject({ code: 190 });
  });
});
