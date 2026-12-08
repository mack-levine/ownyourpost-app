import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { forgetMetaUser, signedRequestUser } from './meta-removal';
import { seal } from './token-box';

const SECRET = 'app-secret-test';
const sign = (payload: string, secret = SECRET) => {
  const body = Buffer.from(payload, 'utf8').toString('base64url');
  return `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}`;
};

describe('signed requests from Meta', () => {
  it('reads the user id exactly, as a number or as text', () => {
    expect(signedRequestUser(SECRET, sign('{"algorithm":"HMAC-SHA256","issued_at":1,"user_id":17841405793187218}'))).toBe('17841405793187218');
    expect(signedRequestUser(SECRET, sign('{"user_id":"218471","algorithm":"HMAC-SHA256"}'))).toBe('218471');
  });

  it('refuses another secret, a changed payload, another algorithm and junk', () => {
    const good = sign('{"algorithm":"HMAC-SHA256","user_id":"1"}');
    expect(signedRequestUser(SECRET, sign('{"algorithm":"HMAC-SHA256","user_id":"1"}', 'someone-else'))).toBeNull();
    const [sig] = good.split('.');
    expect(signedRequestUser(SECRET, `${sig}.${Buffer.from('{"algorithm":"HMAC-SHA256","user_id":"2"}').toString('base64url')}`)).toBeNull();
    expect(signedRequestUser(SECRET, sign('{"algorithm":"none","user_id":"1"}'))).toBeNull();
    expect(signedRequestUser(SECRET, sign('{"algorithm":"HMAC-SHA256"}'))).toBeNull();
    expect(signedRequestUser(SECRET, `${good}.x`)).toBeNull();
    expect(signedRequestUser(SECRET, null)).toBeNull();
    expect(signedRequestUser(SECRET, 'nonsense')).toBeNull();
  });
});

describe('forgetting a person', () => {
  it('deletes only that person’s saved sign-ins and skips records it cannot read', async () => {
    const key = randomBytes(32);
    const tokens = (userId: string, account: string) => seal(key, JSON.stringify({ userId, username: 'x', accessToken: 't' }), account);
    const forgotten: string[] = [];
    const n = await forgetMetaUser({
      secrets: async () => [
        { accountId: 'a1', ciphertext: tokens('111', 'a1') },
        { accountId: 'a2', ciphertext: tokens('222', 'a2') },
        { accountId: 'a3', ciphertext: tokens('111', 'a3') },
        { accountId: 'a4', ciphertext: tokens('111', 'someone-else') },
        { accountId: 'a5', ciphertext: 'not sealed' },
        { accountId: 'a6', ciphertext: seal(key, JSON.stringify({ userId: '999', appScopedId: '111' }), 'a6') },
      ],
      forget: async (id) => { forgotten.push(id); return true; },
    }, key, '111');
    expect(n).toBe(3);
    expect(forgotten).toEqual(['a1', 'a3', 'a6']);
  });

  it('reads again a sign-in that changed meanwhile: renewed goes, someone else’s stays', async () => {
    const key = randomBytes(32);
    const sealed = (userId: string) => seal(key, JSON.stringify({ userId }), 'a1');
    for (const [after, want] of [['111', 1], ['222', 0]] as const) {
      let row: string | null = sealed('111');
      let first = true;
      const n = await forgetMetaUser({
        secrets: async () => (row ? [{ accountId: 'a1', ciphertext: row }] : []),
        forget: async (_id, ciphertext) => {
          if (first) { first = false; row = sealed(after); }
          if (ciphertext !== row) return false;
          row = null;
          return true;
        },
      }, key, '111');
      expect(n).toBe(want);
      expect(row === null).toBe(want === 1);
    }
    await expect(forgetMetaUser({ secrets: async () => [{ accountId: 'a1', ciphertext: sealed('111') }], forget: async () => false }, key, '111')).rejects.toThrow(/kept changing/);
  });
});
