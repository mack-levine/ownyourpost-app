import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newNonce, openState, sealState, type ConnectState } from './oauth-state';

const key = randomBytes(32);
const state = (over: Partial<ConnectState> = {}): ConnectState => ({
  provider: 'threads', workspaceId: 'w1', accountId: 'a1', userId: 'u1', nonce: newNonce(), expiresAt: 2_000, ...over,
});

describe('connect state', () => {
  it('round-trips for the browser that started it', () => {
    const s = state();
    expect(openState(key, sealState(key, s), s.nonce, 1_000)).toEqual(s);
  });

  it('refuses a changed value', () => {
    const s = state();
    const sealed = sealState(key, s);
    const [body, sig] = sealed.split('.');
    const other = Buffer.from(JSON.stringify({ ...s, accountId: 'a2' }), 'utf8').toString('base64url');
    expect(openState(key, `${other}.${sig}`, s.nonce, 1_000)).toBeNull();
    expect(openState(key, `${body}.${sig}x`, s.nonce, 1_000)).toBeNull();
    expect(openState(key, `${body}.${sig}.extra`, s.nonce, 1_000)).toBeNull();
  });

  it('refuses another key, another browser, an expired value and junk', () => {
    const s = state();
    const sealed = sealState(key, s);
    expect(openState(randomBytes(32), sealed, s.nonce, 1_000)).toBeNull();
    expect(openState(key, sealed, newNonce(), 1_000)).toBeNull();
    expect(openState(key, sealed, undefined, 1_000)).toBeNull();
    expect(openState(key, sealed, s.nonce, 2_001)).toBeNull();
    expect(openState(key, null, s.nonce, 1_000)).toBeNull();
    expect(openState(key, 'nonsense', s.nonce, 1_000)).toBeNull();
  });
});
