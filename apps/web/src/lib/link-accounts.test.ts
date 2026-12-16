import { describe, expect, it } from 'vitest';
import { PLATFORM_LABELS } from './platforms';
import { handOffLink } from '@sentstamp/connectors';
import { LINK_FAILED, OPENS_FILLED_IN, PLATFORM_ORDER, POSTS_ITSELF, handleExample, linkReturn, whatLinkingDoes } from './link-accounts';

const WS = 'b65d63bf-0133-490e-bb72-7d038e29645c';

describe('linking accounts', () => {
  it('shows every platform exactly once', () => {
    expect([...PLATFORM_ORDER].sort()).toEqual(Object.keys(PLATFORM_LABELS).sort());
    expect(new Set(PLATFORM_ORDER).size).toBe(PLATFORM_ORDER.length);
  });

  it('says a platform posts by itself only where Own Your Post can do that today', () => {
    expect([...POSTS_ITSELF].sort()).toEqual(['bluesky', 'discord', 'facebook_page', 'instagram', 'linkedin', 'mastodon', 'pinterest', 'slack', 'telegram', 'threads', 'x', 'youtube']);
    expect(whatLinkingDoes('bluesky')).toMatch(/by itself/);
    expect(whatLinkingDoes('x')).toMatch(/by itself/);
    expect(whatLinkingDoes('pinterest')).toMatch(/by itself/);
    expect(whatLinkingDoes('linkedin')).toMatch(/by itself/);
    for (const p of ['tiktok', 'google_business', 'substack', 'reddit']) {
      expect(whatLinkingDoes(p)).toMatch(/^You post; one tap copies the words/);
    }
  });

  it('says "filled in" exactly where the hand-off link fills the words in', () => {
    for (const p of PLATFORM_ORDER) {
      expect([p, handOffLink(p, { text: 'Kiln day', handle: 'pinehill@mastodon.social', photoUrl: 'https://files.example/mug.jpg' }).filled])
        .toEqual([p, OPENS_FILLED_IN.has(p)]);
    }
  });

  it('gives Bluesky its full-address example', () => {
    expect(handleExample('bluesky')).toBe('name.bsky.social');
    expect(handleExample('instagram')).toBe('@yourhandle');
    expect(handleExample('mastodon')).toBe('name@mastodon.social');
  });

  it('returns to the Link accounts screen only for the word "link", and to the business page otherwise', () => {
    expect(linkReturn('link', WS, 'added', { platform: 'x' })).toBe(`/link?notice=added&p=x&w=${WS}#b-${WS}`);
    expect(linkReturn(null, WS, 'added')).toBe(`/w/${WS}/accounts?notice=added`);
    // A made-up address in the hidden field is never followed.
    for (const bad of ['https://evil.example', '//evil.example', '/login', 'javascript:alert(1)', ['link'], undefined]) {
      expect(linkReturn(bad, WS, 'failed')).toBe(`/w/${WS}/accounts?notice=failed`);
    }
  });

  it('carries the reason, and only a real platform name', () => {
    expect(linkReturn('link', WS, 'added_not_auto', { platform: 'bluesky', why: 'bad_password' }))
      .toBe(`/link?notice=added_not_auto&why=bad_password&p=bluesky&w=${WS}#b-${WS}`);
    expect(linkReturn(null, WS, 'failed', { platform: 'not-a-platform&x=1' })).toBe(`/w/${WS}/accounts?notice=failed`);
  });

  it('knows which notices mean nothing was linked', () => {
    expect(LINK_FAILED.has('exists')).toBe(true);
    expect(LINK_FAILED.has('added')).toBe(false);
    expect(LINK_FAILED.has('added_not_auto')).toBe(false);
  });
});
