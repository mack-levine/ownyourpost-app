import { describe, expect, it } from 'vitest';
import { repliesOn } from './switch';

describe('repliesOn', () => {
  const a = '00000000-0000-4000-8000-000000000001';
  const b = '00000000-0000-4000-8000-000000000002';
  it('is off without REPLIES_ENABLED', () => {
    expect(repliesOn(a, { REPLIES_WORKSPACES: a })).toBe(false);
  });
  it('is off everywhere in production when no businesses are listed', () => {
    expect(repliesOn(a, { REPLIES_ENABLED: 'on', NODE_ENV: 'production' })).toBe(false);
  });
  it('is on in development with no list (practice mode)', () => {
    expect(repliesOn(a, { REPLIES_ENABLED: 'on', NODE_ENV: 'development' })).toBe(true);
  });
  it('is on only for listed businesses', () => {
    const env = { REPLIES_ENABLED: 'on', NODE_ENV: 'production', REPLIES_WORKSPACES: ` ${a} ,` };
    expect(repliesOn(a, env)).toBe(true);
    expect(repliesOn(b, env)).toBe(false);
    expect(repliesOn(undefined, env)).toBe(false);
  });
});
