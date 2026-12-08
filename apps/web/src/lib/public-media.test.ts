import { describe, expect, it } from 'vitest';
import { publicMediaUrl, verifyMediaTicket } from './public-media.ts';

describe('public media URLs', () => {
  it('uses the configured host and a signature the route can check', () => {
    const url = new URL(publicMediaUrl('https://media.example', 'ws/a/slide.jpg', 'secret-at-least-32-characters-long', 1_700_000_000_000));
    expect(url.origin).toBe('https://media.example');
    expect(url.pathname).toBe('/api/media/tiktok');
    expect(verifyMediaTicket(url.searchParams.get('k')!, url.searchParams.get('e')!, url.searchParams.get('s')!, 'secret-at-least-32-characters-long', 1_700_000_000_000)).toBe(true);
    expect(verifyMediaTicket(url.searchParams.get('k')!, url.searchParams.get('e')!, 'nope', 'secret-at-least-32-characters-long', 1_700_000_000_000)).toBe(false);
  });

  it('rejects an expired ticket and a key that tries to leave the bucket', () => {
    const url = new URL(publicMediaUrl('https://app.example/', 'ws/a/slide.jpg', 'secret-at-least-32-characters-long', 1_000));
    expect(verifyMediaTicket('ws/a/slide.jpg', url.searchParams.get('e')!, url.searchParams.get('s')!, 'secret-at-least-32-characters-long', Date.now() + 86_400_000)).toBe(false);
    expect(verifyMediaTicket('../etc/passwd', '9999999999', 'x', 'secret-at-least-32-characters-long', 1_000)).toBe(false);
  });
});
