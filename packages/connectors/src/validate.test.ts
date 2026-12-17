import { describe, expect, it } from 'vitest';
import { CAPABILITIES } from './capabilities';
import { composeLink } from './assisted';
import type { Rendition, TargetInput, ValidationResult } from './types';
import { countHashtags, countMentions, measureLength, validateTarget, xWeightedLength } from './validate';

const img = (o: Partial<Rendition> = {}): Rendition => ({
  assetId: 'a1', specKey: 'k', url: 'https://fake.invalid/a1', mime: 'image/jpeg', width: 1080, height: 1350, bytes: 500_000, ...o,
});
const vid = (o: Partial<Rendition> = {}): Rendition => ({
  assetId: 'v1', specKey: 'k', url: 'https://fake.invalid/v1', mime: 'video/mp4', width: 1080, height: 1920, bytes: 20_000_000, durationMs: 30_000, ...o,
});
const target = (o: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'acct', postType: 'feed_image', caption: 'Fresh mailbox drop today.', overrides: {},
  media: [img()], disclosure: {}, scheduledAt: '2026-11-01T15:00:00Z', ...o,
});
const codes = (r: ValidationResult[]) => r.map((x) => x.code);
const errors = (r: ValidationResult[]) => codes(r.filter((x) => x.severity === 'error'));

describe('length units', () => {
  it('counts graphemes, UTF-16 units and bytes differently for emoji', () => {
    const family = '👨‍👩‍👧‍👦';
    expect(measureLength(family, 'graphemes')).toBe(1);
    expect(measureLength(family, 'utf16')).toBe(11);
    expect(measureLength(family, 'bytes_utf8')).toBe(25);
    expect(measureLength('é', 'bytes_utf8')).toBe(2);
  });

  it('weights X text per x.md: URLs 23, CJK and emoji 2, Latin 1', () => {
    expect(xWeightedLength('hello')).toBe(5);
    expect(xWeightedLength('日本語')).toBe(6);
    expect(xWeightedLength('👨‍👩‍👧‍👦')).toBe(2);
    expect(xWeightedLength('🇺🇸')).toBe(2);
    expect(xWeightedLength('see https://example.com/a/very/long/path/that/keeps/going/on')).toBe(4 + 23);
    expect(xWeightedLength('https://a.co')).toBe(23);
    expect(xWeightedLength('visit pinehillpottery.com.')).toBe(6 + 23 + 1);
    expect(xWeightedLength('mail zip@pinehillpottery.com')).toBe(28); // emails aren't links
    expect(xWeightedLength('café')).toBe(4); // NFC first
  });

  it('counts hashtags and mentions outside links', () => {
    expect(countHashtags('#mail #club https://x.com/#frag')).toBe(2);
    expect(countMentions('@zip and @jack_b, not zip@pinehillpottery.com')).toBe(2);
  });
});

describe('validateTarget: captions', () => {
  it('Bluesky counts emoji as one grapheme each', () => {
    const ok = target({ postType: 'text', media: [], caption: '👍🏽'.repeat(300) });
    expect(errors(validateTarget(CAPABILITIES.bluesky, ok))).toEqual([]);
    const over = target({ postType: 'text', media: [], caption: '👍🏽'.repeat(301) });
    expect(errors(validateTarget(CAPABILITIES.bluesky, over))).toEqual(['caption.too_long']);
  });

  it('Bluesky also enforces the 3,000-byte cap', () => {
    const t = target({ postType: 'text', media: [], caption: '👨‍👩‍👧‍👦'.repeat(300) });
    const r = validateTarget(CAPABILITIES.bluesky, t);
    expect(errors(r)).toEqual(['caption.too_long_bytes']);
    expect(r[0]!.autoFix).toBe('truncate_suggest');
  });

  it('X counts a short link as 23', () => {
    const link = ' https://a.co';
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'text', media: [], caption: 'x'.repeat(256) + link })))).toEqual([]);
    const r = validateTarget(CAPABILITIES.x, target({ postType: 'text', media: [], caption: 'x'.repeat(257) + link }));
    expect(errors(r)).toEqual(['caption.too_long']);
    expect(r[0]!.message).toContain('X counts this caption as 281 characters');
  });

  it('X counts CJK as 2', () => {
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'text', media: [], caption: '語'.repeat(140) })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'text', media: [], caption: '語'.repeat(141) })))).toEqual(['caption.too_long']);
  });

  it('Threads counts bytes, so accented letters count double', () => {
    const r = validateTarget(CAPABILITIES.threads, target({ postType: 'text', media: [], caption: 'é'.repeat(300) }));
    expect(errors(r)).toEqual(['caption.too_long']);
    expect(r[0]!.message).toContain('emoji and accented letters count extra');
  });

  it('flags too many hashtags, mentions and links', () => {
    const tags = Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' ');
    expect(errors(validateTarget(CAPABILITIES.instagram, target({ caption: tags })))).toEqual(['caption.too_many_hashtags']);
    const people = Array.from({ length: 21 }, (_, i) => `@user${i}`).join(' ');
    expect(errors(validateTarget(CAPABILITIES.instagram, target({ caption: people })))).toEqual(['caption.too_many_mentions']);
    const links = Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`).join(' ');
    expect(errors(validateTarget(CAPABILITIES.threads, target({ postType: 'text', media: [], caption: links })))).toEqual(['caption.too_many_links']);
  });

  it('warns that Instagram caption links are not clickable', () => {
    const r = validateTarget(CAPABILITIES.instagram, target({ caption: 'Join at pinehillpottery.com' }));
    expect(r).toEqual([expect.objectContaining({ code: 'caption.link_not_clickable', severity: 'warning' })]);
  });
});

describe('validateTarget: post types, titles and media', () => {
  it('rejects a post type the platform API lacks', () => {
    expect(codes(validateTarget(CAPABILITIES.instagram, target({ postType: 'text', media: [] })))).toEqual(['post_type.unsupported']);
  });

  it('caps an Instagram carousel at 20 items', () => {
    const twenty = target({ postType: 'carousel', media: Array.from({ length: 20 }, () => img()) });
    expect(errors(validateTarget(CAPABILITIES.instagram, twenty))).toEqual([]);
    const r = validateTarget(CAPABILITIES.instagram, target({ postType: 'carousel', media: Array.from({ length: 21 }, () => img()) }));
    expect(errors(r)).toEqual(['media.too_many']);
    expect(r[0]!.message).toBe('Instagram allows up to 20 photos or videos in a carousel; this one has 21. Remove 1.');
  });

  it('needs at least 2 carousel items and a photo for a photo post', () => {
    expect(errors(validateTarget(CAPABILITIES.instagram, target({ postType: 'carousel', media: [img()] })))).toEqual(['media.too_few']);
    expect(errors(validateTarget(CAPABILITIES.instagram, target({ media: [] })))).toEqual(['media.too_few']);
  });

  it('needs per-post consent and the YouTube choices; the title may come from the caption', () => {
    const base = { postType: 'video' as const, media: [vid({ width: 1920, height: 1080 })] };
    const chosen = { consentGiven: true, privacyStatus: 'unlisted', madeForKids: false };
    expect(errors(validateTarget(CAPABILITIES.youtube, target({ ...base, overrides: chosen })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.youtube, target({ ...base, overrides: { privacyStatus: 'public', madeForKids: false } })))).toEqual(['consent.missing']);
    expect(errors(validateTarget(CAPABILITIES.youtube, target({ ...base, overrides: { consentGiven: true } })))).toEqual(['choice.missing', 'choice.missing']);
    expect(errors(validateTarget(CAPABILITIES.youtube, target({ ...base, overrides: { ...chosen, title: 'How Pine Hill packs a box' } })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.youtube, target({ ...base, overrides: { ...chosen, title: 'x'.repeat(101) } })))).toEqual(['title.too_long']);
  });

  it('checks format, shape, size and duration against the spec', () => {
    const ig = CAPABILITIES.instagram;
    const png = validateTarget(ig, target({ media: [img({ mime: 'image/png' })] }));
    expect(png).toEqual([expect.objectContaining({ code: 'media.format', field: 'media[0].mime', autoFix: 'rerender' })]);
    expect(errors(validateTarget(ig, target({ media: [img({ width: 1080, height: 1920 })] })))).toEqual(['media.aspect']);
    expect(errors(validateTarget(ig, target({ media: [img({ bytes: 9_000_000 })] })))).toEqual(['media.too_large']);
    expect(errors(validateTarget(ig, target({ media: [vid()] })))).toEqual(['media.kind_unsupported']);
    expect(errors(validateTarget(ig, target({ postType: 'reel_short', media: [vid({ durationMs: 2_000 })] })))).toEqual(['media.too_short']);
    expect(errors(validateTarget(ig, target({ postType: 'reel_short', media: [vid({ durationMs: 16 * 60_000 })] })))).toEqual(['media.too_long']);
    // A phone video (1080x1920) and full HD go to X as they are; only past 1920 on a side is refused.
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'video', media: [vid({ width: 1080, height: 1920 })] })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'video', media: [vid({ width: 1920, height: 1080 })] })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.x, target({ postType: 'video', media: [vid({ width: 2560, height: 2000 })] })))).toEqual(['media.dimensions', 'media.dimensions']);
  });

  it('accepts a LinkedIn PDF document with a title and rejects one without', () => {
    const doc = img({ mime: 'application/pdf', width: 0, height: 0, bytes: 2_000_000 });
    expect(errors(validateTarget(CAPABILITIES.linkedin, target({ postType: 'document', media: [doc], overrides: { title: 'Q4 results' } })))).toEqual([]);
    expect(errors(validateTarget(CAPABILITIES.linkedin, target({ postType: 'document', media: [doc] })))).toEqual(['title.missing']);
  });
});

describe('validateTarget: TikTok choices', () => {
  const tt = CAPABILITIES.tiktok;
  const base = { postType: 'video' as const, media: [vid()] };

  it('lets an inbox photo draft skip privacy, which the creator picks in TikTok', () => {
    const photo = img({ mime: 'image/jpeg', width: 1080, height: 1920 });
    const inbox = validateTarget(tt, target({
      postType: 'carousel', media: [photo],
      overrides: { consentGiven: true, tiktokPostMode: 'MEDIA_UPLOAD' },
    }));
    expect(errors(inbox)).toEqual([]);
    const direct = validateTarget(tt, target({
      postType: 'carousel', media: [photo],
      overrides: { consentGiven: true, tiktokPostMode: 'DIRECT_POST' },
    }));
    expect(errors(direct)).toEqual(['privacy.not_chosen']);
  });

  it('needs consent and a privacy choice on every post', () => {
    expect(errors(validateTarget(tt, target({ ...base, overrides: { privacyLevel: 'PUBLIC_TO_EVERYONE' } })))).toEqual(['consent.missing']);
    expect(errors(validateTarget(tt, target({ ...base, overrides: { consentGiven: true } })))).toEqual(['privacy.not_chosen']);
    expect(errors(validateTarget(tt, target({ ...base, overrides: { consentGiven: true, privacyLevel: 'PUBLIC_TO_EVERYONE' } })))).toEqual([]);
  });

  it('applies the commercial content rules', () => {
    const o = { consentGiven: true, privacyLevel: 'SELF_ONLY' };
    expect(errors(validateTarget(tt, target({ ...base, overrides: { ...o, commercialContent: true } })))).toEqual(['disclosure.commercial_incomplete']);
    expect(errors(validateTarget(tt, target({ ...base, overrides: { ...o, commercialContent: true, brandedContent: true } })))).toEqual(['privacy.branded_private']);
  });

  it('checks the creator duration cap when known', () => {
    const r = validateTarget(tt, target({ ...base, media: [vid({ durationMs: 90_000 })], overrides: { consentGiven: true, privacyLevel: 'MUTUAL_FOLLOW_FRIENDS', maxVideoPostDurationSec: 60 } }));
    expect(errors(r)).toEqual(['media.too_long']);
  });
});

describe('validateTarget: messages', () => {
  it('writes every message as a plain sentence and never uses the banned label word', () => {
    const results = [
      ...validateTarget(CAPABILITIES.instagram, target({ postType: 'carousel', caption: '#a '.repeat(40), media: Array.from({ length: 21 }, () => img({ mime: 'image/png', bytes: 9e6 })) })),
      ...validateTarget(CAPABILITIES.tiktok, target({ postType: 'video', media: [vid({ durationMs: 700_000 })] })),
      ...validateTarget(CAPABILITIES.bluesky, target({ postType: 'text', media: [], caption: 'x'.repeat(400), disclosure: { synthetic: true } })),
    ];
    expect(results.length).toBeGreaterThan(5);
    for (const r of results) {
      expect(r.message).toMatch(/^[A-Z].*[.]$/);
      expect(r.message).not.toMatch(/\bAI\b/);
    }
    expect(codes(results)).toContain('disclosure.unsupported');
  });
});

describe('compose links for assisted posting', () => {
  it('fills the caption into the platform share link, encoded', () => {
    expect(composeLink('x', 'Mail day & pen pals #pottery')).toBe('https://x.com/intent/tweet?text=Mail%20day%20%26%20pen%20pals%20%23pottery');
    expect(composeLink('bluesky', 'hi')).toBe('https://bsky.app/intent/compose?text=hi');
    expect(composeLink('instagram', 'hi')).toBeNull();
  });
});
