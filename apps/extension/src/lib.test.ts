import { describe, expect, it } from 'vitest';
import {
  accountLabel, addIdea, draftBody, draftProblem, errorMessage, hostPattern, ideasToMarkdown, isKey, makeIdea,
  mergeIntoCaption, normalizeBase, safeLink, MAX_IDEAS,
} from './lib.js';

const KEY = `sst_${'a'.repeat(43)}`;

describe('keys and site addresses', () => {
  it('accepts only Own Your Post keys', () => {
    expect(isKey(KEY)).toBe(true);
    expect(isKey(`  ${KEY}\n`)).toBe(true);
    expect(isKey('sst_short')).toBe(false);
    expect(isKey(`sk_${'a'.repeat(43)}`)).toBe(false);
  });

  it('turns a typed address into an https origin', () => {
    expect(normalizeBase('')).toBe('https://ownyourpost.io');
    expect(normalizeBase('ownyourpost.io/w/abc')).toBe('https://ownyourpost.io');
    expect(normalizeBase('https://staging.example.vercel.app/')).toBe('https://staging.example.vercel.app');
    expect(normalizeBase('http://localhost:3111')).toBe('http://localhost:3111');
    expect(normalizeBase('http://example.com')).toBeNull();
    expect(normalizeBase('https://user:pw@example.com')).toBeNull();
    expect(normalizeBase('javascript:alert(1)')).toBeNull();
  });

  it('makes a match pattern without the port', () => {
    expect(hostPattern('http://localhost:3111')).toBe('http://localhost/*');
    expect(hostPattern('https://ownyourpost.io')).toBe('https://ownyourpost.io/*');
  });
});

describe('drafts', () => {
  it('always sends a draft with no time', () => {
    expect(draftBody('  Hello  ', ['a', 'b'])).toEqual({ caption: 'Hello', scheduledAt: null, accounts: [{ id: 'a' }, { id: 'b' }] });
  });

  it('says what is missing before calling the API', () => {
    expect(draftProblem('   ', ['a'])).toBe('Write something first.');
    expect(draftProblem('Hi', [])).toBe('Pick at least one account.');
    expect(draftProblem('x'.repeat(10_001), ['a'])).toMatch(/over 10,000/);
    expect(draftProblem('Hi', Array.from({ length: 21 }, (_, i) => String(i)))).toMatch(/at most 20/);
    expect(draftProblem('Hi', ['a'])).toBeNull();
  });

  it('uses Own Your Post’s own words for a refusal', () => {
    expect(errorMessage(422, { error: { code: 'invalid_post', message: 'x @a: too long.', problems: ['x @a: too long.', 'bluesky @b: too long.'] } }))
      .toBe('x @a: too long. bluesky @b: too long.');
    expect(errorMessage(0, null)).toMatch(/could not be reached/);
    expect(errorMessage(502, '<html>')).toMatch(/\(502\)/);
  });

  it('names accounts the way people know them', () => {
    expect(accountLabel({ platform: 'x', handle: 'pinehillpottery' })).toBe('X @pinehillpottery');
    expect(accountLabel({ platform: 'bluesky', handle: '@zip.bsky.social' })).toBe('Bluesky @zip.bsky.social');
    expect(accountLabel({ platform: 'discord', handle: 'general' })).toBe('Discord general');
    expect(accountLabel({ platform: 'facebook_page', handle: null, name: 'Pine Hill' })).toBe('Facebook @Pine Hill');
    expect(accountLabel({ platform: 'threads' })).toBe('Threads');
  });

  it('adds selected words below what is already written', () => {
    expect(mergeIntoCaption('', '  new  ')).toBe('new');
    expect(mergeIntoCaption('first  \n', 'second')).toBe('first\n\nsecond');
    expect(mergeIntoCaption('first', '   ')).toBe('first');
  });
});

describe('ideas', () => {
  const now = new Date('2026-12-04T15:00:00Z');

  it('keeps only http and https links', () => {
    expect(safeLink('https://x.com/a/status/1')).toBe('https://x.com/a/status/1');
    expect(safeLink('javascript:alert(1)')).toBeNull();
    expect(safeLink('not a link')).toBeNull();
  });

  it('saves words and where they were, and nothing when both are empty', () => {
    expect(makeIdea({ text: ' A line ', url: 'https://example.com/p', title: 'Page', now, id: '1' }))
      .toEqual({ id: '1', text: 'A line', url: 'https://example.com/p', title: 'Page', savedAt: '2026-12-04T15:00:00.000Z' });
    expect(makeIdea({ text: '', url: 'chrome://settings', now, id: '2' })).toBeNull();
  });

  it('puts the newest first, keeps a repeat once and stops at the limit', () => {
    const a = makeIdea({ text: 'A', url: 'https://e.com', now, id: 'a' });
    const b = makeIdea({ text: 'B', url: 'https://e.com', now, id: 'b' });
    const again = makeIdea({ text: 'A', url: 'https://e.com', now, id: 'c' });
    expect(addIdea(addIdea(addIdea([], a), b), again).map((i) => i.id)).toEqual(['c', 'b']);
    const full = Array.from({ length: MAX_IDEAS }, (_, i) => makeIdea({ text: `t${i}`, now, id: `i${i}`, url: '' }));
    expect(addIdea(full, b)).toHaveLength(MAX_IDEAS);
  });

  it('writes ideas as Markdown, dated in the person’s own time zone', () => {
    const noon = new Date(2026, 11, 4, 12, 0, 0); // local noon, so the date is the 4th in any time zone
    const md = ideasToMarkdown([makeIdea({ text: 'Line one\nLine two', url: 'https://e.com/x', title: 'A  page', now: noon, id: 'a' })], noon);
    expect(md).toBe('# Saved ideas\n\nDownloaded from Own Your Post on 2026-12-04.\n\n## 2026-12-04: A page\n\n> Line one\n> Line two\n\nLink: https://e.com/x\n');
  });
});
