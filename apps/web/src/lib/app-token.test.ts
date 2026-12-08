import { describe, expect, it } from 'vitest';
import { notWebSignIn } from './app-token';

const token = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`;

describe('notWebSignIn', () => {
  it('passes a person\'s own web sign-in', () => {
    expect(notWebSignIn(token({ sub: 'u', role: 'authenticated', aud: 'authenticated' }))).toBe(false);
    expect(notWebSignIn(token({ sub: 'u', role: 'authenticated', client_id: '' }))).toBe(false);
  });

  it('catches a token issued to an OAuth app, with or without the hook, and anything unreadable', () => {
    expect(notWebSignIn(token({ sub: 'u', role: 'authenticated', client_id: 'abc' }))).toBe(true);
    expect(notWebSignIn(token({ sub: 'u', role: 'anon', aud: 'https://ownyourpost.io/mcp', client_id: 'abc' }))).toBe(true);
    expect(notWebSignIn(token({ sub: 'u', role: 'anon' }))).toBe(true);
    expect(notWebSignIn('aaa.%%%.bbb')).toBe(true);
    expect(notWebSignIn(null)).toBe(true);
    expect(notWebSignIn(undefined)).toBe(true);
  });
});
