import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hasTokenKey, open, seal, tokenKey } from './token-box';

const key = randomBytes(32);

describe('token box', () => {
  it('opens what it sealed, and never stores the text in the clear', () => {
    const sealed = seal(key, '{"refreshJwt":"secret-value"}', 'account-1');
    expect(sealed).not.toContain('secret-value');
    expect(open(key, sealed, 'account-1')).toBe('{"refreshJwt":"secret-value"}');
  });

  it('seals the same text differently each time', () => {
    expect(seal(key, 'same', 'a')).not.toBe(seal(key, 'same', 'a'));
  });

  it('refuses a value moved to another account, changed, or sealed with another key', () => {
    const sealed = seal(key, 'tokens', 'account-1');
    expect(() => open(key, sealed, 'account-2')).toThrow();
    const parts = sealed.split('.');
    parts[3] = Buffer.from('other').toString('base64url');
    expect(() => open(key, parts.join('.'), 'account-1')).toThrow();
    expect(() => open(randomBytes(32), sealed, 'account-1')).toThrow();
    expect(() => open(key, 'not-a-record', 'account-1')).toThrow('unreadable');
  });

  it('uses TOKEN_KEY when set, and accepts only 32 bytes', () => {
    expect(tokenKey({ TOKEN_KEY: key.toString('base64') })).toEqual(key);
    expect(hasTokenKey({ TOKEN_KEY: key.toString('base64') })).toBe(true);
    expect(hasTokenKey({ TOKEN_KEY: 'c2hvcnQ=', UPLOAD_SIGNING_SECRET: 's'.repeat(40) })).toBe(false);
    expect(() => tokenKey({ TOKEN_KEY: 'c2hvcnQ=' })).toThrow('32 bytes');
  });

  it('otherwise derives a steady key of its own from the signing secret', () => {
    const secret = 'an-existing-signing-secret-of-40-chars!!';
    const derived = tokenKey({ UPLOAD_SIGNING_SECRET: secret });
    expect(derived).toHaveLength(32);
    expect(tokenKey({ UPLOAD_SIGNING_SECRET: secret })).toEqual(derived);
    expect(derived.toString('utf8')).not.toContain(secret.slice(0, 8));
    expect(tokenKey({ UPLOAD_SIGNING_SECRET: `${secret}x` })).not.toEqual(derived);
    expect(open(derived, seal(derived, 'tokens', 'a'), 'a')).toBe('tokens');
    expect(hasTokenKey({})).toBe(false);
    expect(hasTokenKey({ UPLOAD_SIGNING_SECRET: 'too-short' })).toBe(false);
  });
});
