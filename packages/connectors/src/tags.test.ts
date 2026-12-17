import { describe, expect, it } from 'vitest';
import { splitThread } from './thread';
import { cleanHandle, handlesFor, mentionText, resolveParts, resolveTags, taggedNames } from './tags';

const PEOPLE = [
  { name: 'Jane Doe', handles: { x: 'janedoe', instagram: 'jane.doe', bluesky: 'jane.bsky.social', reddit: 'jane_d', mastodon: 'jane@mastodon.social' } },
  { name: 'Sam', handles: { x: 'samx' } },
];
const say = (text: string, platform: string) => resolveTags(text, platform, handlesFor(PEOPLE, platform));

describe('resolveTags', () => {
  it('gives each platform its own handle, and the rest of the words stay the same', () => {
    const text = 'Big thanks to @[Jane Doe] and @[Sam] for today.';
    expect(say(text, 'x')).toBe('Big thanks to @janedoe and @samx for today.');
    expect(say(text, 'instagram')).toBe('Big thanks to @jane.doe and Sam for today.');
    expect(say(text, 'bluesky')).toBe('Big thanks to @jane.bsky.social and Sam for today.');
    expect(say(text, 'reddit')).toBe('Big thanks to u/jane_d and Sam for today.');
    expect(say(text, 'mastodon')).toBe('Big thanks to @jane@mastodon.social and Sam for today.');
  });

  it('writes the plain name where the platform can’t tag or the name isn’t on the list', () => {
    expect(say('Thanks @[Jane Doe]', 'linkedin')).toBe('Thanks Jane Doe');
    expect(say('Thanks @[Jane Doe]', 'facebook_page')).toBe('Thanks Jane Doe');
    expect(say('Thanks @[Nobody Here]', 'x')).toBe('Thanks Nobody Here');
    expect(resolveTags('Thanks @[Jane Doe]', 'x', null)).toBe('Thanks Jane Doe');
  });

  it('leaves words without tags alone, including ordinary @handles and brackets', () => {
    for (const t of ['Plain words', 'Hi @someone', 'See [this] @ noon', '@[]', '@[a\nb]']) expect(say(t, 'x')).toBe(t);
  });

  it('matches names however they are spaced or capitalised', () => {
    expect(say('@[jane   doe] @[ SAM ]', 'x')).toBe('@janedoe @samx');
  });

  it('resolves each part of a thread', () => {
    expect(resolveParts(['One @[Sam]', 'Two @[Jane Doe]'], 'x', handlesFor(PEOPLE, 'x'))).toEqual(['One @samx', 'Two @janedoe']);
  });
});

describe('taggedNames', () => {
  it('lists each name once, in order', () => {
    expect(taggedNames('@[Sam] then @[Jane Doe] and @[sam] again')).toEqual(['Sam', 'Jane Doe']);
  });
});

describe('cleanHandle', () => {
  it('takes handles typed with @, u/ or as a profile link', () => {
    expect(cleanHandle('x', '@janedoe')).toBe('janedoe');
    expect(cleanHandle('x', 'https://x.com/janedoe')).toBe('janedoe');
    expect(cleanHandle('instagram', 'https://www.instagram.com/jane.doe/')).toBe('jane.doe');
    expect(cleanHandle('bluesky', 'https://bsky.app/profile/Jane.bsky.social')).toBe('jane.bsky.social');
    expect(cleanHandle('youtube', 'https://www.youtube.com/@janedoe')).toBe('janedoe');
    expect(cleanHandle('mastodon', 'https://mastodon.social/@jane')).toBe('jane@mastodon.social');
    expect(cleanHandle('mastodon', '@jane@mastodon.social')).toBe('jane@mastodon.social');
    expect(cleanHandle('reddit', 'u/jane_d')).toBe('jane_d');
    expect(cleanHandle('x', '  ')).toBe('');
  });

  it('refuses what can’t be a handle there', () => {
    expect(cleanHandle('x', 'jane doe')).toBeNull();
    expect(cleanHandle('x', 'waytoolonghandle_123')).toBeNull();
    expect(cleanHandle('bluesky', 'jane')).toBeNull();
    expect(cleanHandle('mastodon', 'jane')).toBeNull();
    expect(cleanHandle('telegram', 'abc')).toBeNull();
  });

  it('writes Reddit as u/name and the rest as @handle', () => {
    expect(mentionText('reddit', 'jane_d')).toBe('u/jane_d');
    expect(mentionText('threads', 'jane.doe')).toBe('@jane.doe');
  });
});

describe('names that are also built-in object keys', () => {
  it('don’t find a handle nobody saved, and don’t crash', () => {
    for (const n of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(say(`Hi @[${n}]`, 'x')).toBe(`Hi ${n}`);
      expect(resolveTags(`Hi @[${n}]`, 'x', {})).toBe(`Hi ${n}`);
    }
    const odd = [{ name: 'constructor', handles: { x: 'ctor_x' } }];
    expect(resolveTags('Hi @[constructor]', 'x', handlesFor(odd, 'x'))).toBe('Hi @ctor_x');
  });
});

describe('splitting a thread', () => {
  it('never cuts a tag in two', () => {
    const rule = { max: 300, unit: 'graphemes' as const };
    const text = `${'a '.repeat(140)}thanks @[Jane Mary Doe] for everything ${'b '.repeat(140)}`.trim();
    const parts = splitThread(text, rule);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.filter((p) => p.includes('@[Jane Mary Doe]'))).toHaveLength(1);
    expect(parts.join(' ')).not.toMatch(/@\[[^\]]*$|^[^[]*\]/m);
    expect(parts.every((p) => [...p].length <= 300)).toBe(true);
    expect(parts.join(' ')).not.toContain('\uE000');
  });

  it('never cuts a tag when it has to cut inside a long run of characters', () => {
    const rule = { max: 300, unit: 'graphemes' as const };
    for (const text of [`${'a'.repeat(295)}@[Jane Doe] more words`, `${'a'.repeat(298)} @[Jane Doe] more`, `@[Jane Doe]${'a'.repeat(400)}`]) {
      const parts = splitThread(text, rule);
      expect(parts.length).toBeGreaterThan(1);
      const tagged = parts.filter((p) => p.includes('@['));
      expect(tagged).toHaveLength(1);
      expect(tagged[0]).toContain('@[Jane Doe]');
      expect(parts.some((p) => /^[^@]*Doe\]/.test(p) || /@\[[^\]]*$/.test(p))).toBe(false);
    }
  });
});
