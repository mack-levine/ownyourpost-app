import { describe, expect, it } from 'vitest';
import { handOffLink } from './assisted';
import type { Platform } from './types';

const WORDS = 'Kiln day & new mugs #pottery';
const ENC = 'Kiln%20day%20%26%20new%20mugs%20%23pottery';

describe('handOffLink', () => {
  it('fills the words into each platform share link, encoded', () => {
    expect(handOffLink('x', { text: WORDS })).toEqual({ url: `https://x.com/intent/tweet?text=${ENC}`, filled: true });
    expect(handOffLink('bluesky', { text: WORDS })).toEqual({ url: `https://bsky.app/intent/compose?text=${ENC}`, filled: true });
    expect(handOffLink('threads', { text: WORDS })).toEqual({ url: `https://www.threads.com/intent/post?text=${ENC}`, filled: true });
  });

  it("opens Mastodon on the account's own server, or Mastodon's share page when the handle has none", () => {
    expect(handOffLink('mastodon', { text: WORDS, handle: 'pinehill@mastodon.social' }).url).toBe(`https://mastodon.social/share?text=${ENC}`);
    expect(handOffLink('mastodon', { text: WORDS, handle: '@pinehill@Toot.Example.org' }).url).toBe(`https://toot.example.org/share?text=${ENC}`);
    expect(handOffLink('mastodon', { text: WORDS, handle: 'pinehill' })).toEqual({ url: `https://share.joinmastodon.org/#text=${ENC}`, filled: true });
    // Never builds a host out of something that isn't one.
    expect(handOffLink('mastodon', { text: 'hi', handle: 'a@evil.example/x?y' }).url).toBe('https://share.joinmastodon.org/#text=hi');
  });

  it('gives Telegram the first link in the words, with the rest as text, or the words alone', () => {
    expect(handOffLink('telegram', { text: 'New mugs https://pinehill.example/mugs today' }).url)
      .toBe('https://t.me/share/url?url=https%3A%2F%2Fpinehill.example%2Fmugs&text=New%20mugs%20%20today');
    expect(handOffLink('telegram', { text: WORDS }).url).toBe(`https://t.me/share/url?url=${ENC}`);
  });

  it('pins the photo on Pinterest, and opens the pin builder when there is no photo', () => {
    const photo = 'https://files.example/media/mug.jpg?token=a&b=c';
    expect(handOffLink('pinterest', { text: WORDS, photoUrl: photo })).toEqual({
      url: `https://www.pinterest.com/pin/create/button/?media=${encodeURIComponent(photo)}&description=${ENC}`, filled: true,
    });
    expect(handOffLink('pinterest', { text: WORDS })).toEqual({ url: 'https://www.pinterest.com/pin-builder/', filled: false });
  });

  it("opens the platform's own create page where the words can't be filled in", () => {
    const pages: [Platform, string][] = [
      ['instagram', 'https://www.instagram.com/'], ['facebook_page', 'https://www.facebook.com/'], ['linkedin', 'https://www.linkedin.com/feed/'],
      ['tiktok', 'https://www.tiktok.com/upload'], ['youtube', 'https://www.youtube.com/upload'], ['google_business', 'https://business.google.com/'],
      ['discord', 'https://discord.com/app'], ['slack', 'https://app.slack.com/client'],
    ];
    for (const [p, url] of pages) expect(handOffLink(p, { text: WORDS, photoUrl: 'https://files.example/a.jpg' })).toEqual({ url, filled: false });
    // The words never leak into a link that wasn't made to carry them.
    for (const [p] of pages) expect(handOffLink(p, { text: WORDS }).url).not.toContain('Kiln');
  });
});

describe('Substack and Reddit hand-off', () => {
  it('copies the words and opens Substack Notes or Reddit’s submit page, since neither fills words in', () => {
    expect(handOffLink('substack', { text: 'Kiln day' })).toEqual({ url: 'https://substack.com/notes', filled: false });
    expect(handOffLink('reddit', { text: 'Kiln day' })).toEqual({ url: 'https://www.reddit.com/submit', filled: false });
  });
});
