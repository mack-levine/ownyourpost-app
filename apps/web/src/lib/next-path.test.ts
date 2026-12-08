import { describe, expect, it } from 'vitest';
import { safeNext } from './next-path';

describe('safeNext', () => {
  it('keeps paths on this site', () => {
    expect(safeNext('/w/abc/posts/def')).toBe('/w/abc/posts/def');
    expect(safeNext('/w/abc/posts?cancelled=1')).toBe('/w/abc/posts?cancelled=1');
  });

  it('drops other sites, sign-in pages, API paths and anything odd', () => {
    const long = '/' + 'x'.repeat(600);
    for (const bad of ['https://evil.example', '//evil.example', '/\\evil.example', '/login', '/auth/confirm', '/api/notify', '/', '', null, 42, '/a b', long]) {
      expect(safeNext(bad)).toBeNull();
    }
  });
});
