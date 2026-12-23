import { describe, expect, it } from 'vitest';
import { captionRule, fits, linksToReply, splitThread, X_PREMIUM_MAX } from './thread';
import { graphemeLength, threadParts, validateTarget, xWeightedLength } from './validate';
import { CAPABILITIES } from './capabilities';
import type { TargetInput } from './types';

const x = captionRule('x')!;
const bsky = captionRule('bluesky')!;
const target = (over: Partial<TargetInput>): TargetInput => ({
  targetId: 't', accountId: 'a', postType: 'text', caption: '', overrides: {}, media: [], disclosure: {}, scheduledAt: '2026-12-14T09:00:00Z', ...over,
});

describe('captionRule: limits per account', () => {
  it('uses the owner setting, then what the platform reported, then the platform default', () => {
    expect(x).toEqual({ max: 280, unit: 'x_weighted' });
    expect(captionRule('x', 'text', { captionMax: X_PREMIUM_MAX })!.max).toBe(25_000);
    expect(captionRule('mastodon', 'text', { captionMaxDetected: 5000 })!.max).toBe(5000);
    expect(captionRule('mastodon', 'text', { captionMax: 800, captionMaxDetected: 5000 })!.max).toBe(800);
    expect(captionRule('mastodon', 'text', { captionMax: 0, captionMaxDetected: null })!.max).toBe(500);
    expect(captionRule('bluesky')!.maxBytes).toBe(3000);
  });

  it('validation takes the account limit from overrides.captionMax', () => {
    const long = 'word '.repeat(200).trim(); // 999 characters
    expect(validateTarget(CAPABILITIES.x, target({ caption: long })).map((r) => r.code)).toEqual(['caption.too_long']);
    expect(validateTarget(CAPABILITIES.x, target({ caption: long, overrides: { captionMax: X_PREMIUM_MAX } }))).toEqual([]);
  });
});

describe('splitThread', () => {
  const para = (n: number, w: string) => Array.from({ length: n }, () => w).join(' ');

  it('breaks at paragraphs first, and every part fits', () => {
    const text = `${para(40, 'alpha')}.\n\n${para(40, 'beta')}.`;
    const parts = splitThread(text, x);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/^alpha.*alpha\.$/);
    expect(parts[1]).toMatch(/^beta/);
    expect(parts.every((p) => fits(p, x))).toBe(true);
  });

  it('then at sentences, then at words, never losing a word', () => {
    const text = `${para(30, 'one')}. ${para(30, 'two')}. ${para(30, 'three')}`;
    const parts = splitThread(text, x);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]!.endsWith('.')).toBe(true);
    expect(parts.join(' ').split(/\s+/)).toEqual(text.split(/\s+/));
    expect(parts.every((p) => xWeightedLength(p) <= 280)).toBe(true);
  });

  it('counts a link as 23 on X and never cuts inside it', () => {
    const link = `https://pinehillpottery.example/${'a'.repeat(200)}`;
    const text = `${para(50, 'mugs')} ${link} ${para(20, 'bowls')}`;
    const parts = splitThread(text, x);
    expect(parts.some((p) => p.includes(link))).toBe(true);
    expect(parts.every((p) => fits(p, x))).toBe(true);
  });

  it('ends a part at an ellipsis or a CJK full stop, never after a € sign', () => {
    const at = (text: string, max: number) => splitThread(text, { max, unit: 'graphemes' });
    expect(at('Our weekly bakery box is now on sale and it only costs €20 for the first month of the year', 60)[0]).toBe('Our weekly bakery box is now on sale and it only costs €20');
    expect(at('We thought the kiln was done… Then the lid cracked in half', 40)[0]).toBe('We thought the kiln was done…');
    expect(at('今日は窯の日です。明日はお休みします。また来週', 12)).toEqual(['今日は窯の日です。', '明日はお休みします。', 'また来週']);
  });

  it('counts emoji and CJK the platform way', () => {
    const cjk = '語'.repeat(300); // X weighs each 2, so 140 fit in one part
    const parts = splitThread(cjk, x);
    expect(parts.map((p) => graphemeLength(p))).toEqual([140, 140, 20]);
    const family = '👨‍👩‍👧‍👦';
    const emoji = Array.from({ length: 120 }, () => family).join(' ');
    const bparts = splitThread(emoji, bsky);
    expect(bparts.every((p) => fits(p, bsky))).toBe(true); // 25 bytes each: the 3,000-byte cap bites before 300 graphemes
    expect(bparts.join(' ')).toBe(emoji);
  });

  it('cuts a single word longer than the limit between whole letters', () => {
    const word = 'é'.repeat(700);
    const parts = splitThread(word, bsky);
    expect(parts.map((p) => graphemeLength(p))).toEqual([300, 300, 100]);
    expect(parts.join('')).toBe(word);
  });

  it('adds 1/3 style numbers that still fit', () => {
    const text = para(150, 'clay');
    const parts = splitThread(text, x, { numbered: true });
    expect(parts.length).toBeGreaterThan(2);
    parts.forEach((p, i) => expect(p.endsWith(`\n${i + 1}/${parts.length}`)).toBe(true));
    expect(parts.every((p) => fits(p, x))).toBe(true);
  });

  it('leaves text that already fits as one part', () => {
    expect(splitThread('  Kiln opens Saturday.  ', x)).toEqual(['Kiln opens Saturday.']);
  });
});

describe('linksToReply', () => {
  it('moves the links into their own last part', () => {
    expect(linksToReply('New mugs are in, see https://pinehillpottery.example/shop and pinehillpottery.shop/blog .', x))
      .toEqual(['New mugs are in, see and.', 'https://pinehillpottery.example/shop\npinehillpottery.shop/blog']);
    expect(linksToReply('No links here.', x)).toBeNull();
    expect(linksToReply('https://pinehillpottery.example', x)).toBeNull();
  });
});

describe('thread validation: repeated parts', () => {
  it('refuses two parts with the same words', () => {
    const r = validateTarget(CAPABILITIES.bluesky, {
      targetId: 't', accountId: 'a', postType: 'text', caption: 'x', overrides: { parts: ['Same.', 'Same. ', 'Last.'] }, media: [], disclosure: {},
      scheduledAt: new Date().toISOString(),
    } as TargetInput);
    expect(r.map((x) => x.code)).toContain('thread.repeated_part');
  });
});

describe('threads in validation', () => {
  it('checks each part, and says which part is too long', () => {
    const ok = validateTarget(CAPABILITIES.bluesky, target({ caption: 'x'.repeat(500), overrides: { parts: ['a'.repeat(300), 'b'.repeat(200)] } }));
    expect(ok).toEqual([]);
    const bad = validateTarget(CAPABILITIES.bluesky, target({ caption: 'x', overrides: { parts: ['a', 'b'.repeat(301)] } }));
    expect(bad.map((r) => [r.code, r.field])).toEqual([['caption.too_long', 'parts[1]']]);
    expect(bad[0]!.message).toMatch(/^Part 2 of 2: /);
  });

  it('refuses a thread where the platform has none', () => {
    const r = validateTarget(CAPABILITIES.linkedin, target({ caption: 'Hi', overrides: { parts: ['a', 'b'] } }));
    expect(r.map((v) => v.code)).toContain('thread.unsupported');
  });

  it('reads parts only when there are two or more real ones', () => {
    expect(threadParts({ parts: ['one'] })).toBeNull();
    expect(threadParts({ parts: ['one', ' '] })).toBeNull();
    expect(threadParts({ parts: ['one', 'two'] })).toEqual(['one', 'two']);
  });
});
