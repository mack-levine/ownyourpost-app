import { describe, expect, it } from 'vitest';
import type { Latest } from './results';
import { averages, crossPosts, didntLand, hasLink, kindOf, MIN_TO_COMPARE, readsItself, type WorkingRow } from './whats-working';

const NOW = Date.parse('2026-12-17T15:00:00Z');
const row = (id: string, over: Partial<WorkingRow> = {}): WorkingRow => ({
  id, postId: 'p1', caption: 'Words', postType: 'text', platform: 'threads', published_at: '2026-12-15T15:00:00Z', scheduled_at: null,
  permalink: null, confirmation: 'read_back', hand: false, campaign: null, ...over,
});
const latest = (values: Latest['values']): Latest => ({ values, at: '2026-12-16T15:00:00Z', source: 'Threads', fields: {} });

describe('crossPosts', () => {
  it('puts each post that went to two or more platforms in one row, and names the platform with the most reactions', () => {
    const rows = [
      row('t', { platform: 'threads' }), row('b', { platform: 'bluesky' }), row('x', { platform: 'x' }),
      row('solo', { postId: 'p2', platform: 'threads' }),
    ];
    const results = new Map([['t', latest({ likes: 11, comments: 10, shares: 6, views: 1283 })], ['b', latest({ likes: 0, comments: 1 })]]);
    const out = crossPosts(rows, results);
    expect(out).toHaveLength(1);
    expect(out[0]!.best).toBe('threads');
    expect(out[0]!.cells.map((c) => [c.platform, c.reactions, c.views, c.read])).toEqual([
      ['bluesky', 1, null, true], ['threads', 27, 1283, true], ['x', null, null, false],
    ]);
  });

  it('names no best platform while every platform has 0 reactions, and breaks a tie on views', () => {
    const none = crossPosts([row('a'), row('b', { platform: 'bluesky' })], new Map([['a', latest({ likes: 0, views: 9 })], ['b', latest({ likes: 0 })]]));
    expect(none[0]!.best).toBeNull();
    const tie = crossPosts([row('a'), row('b', { platform: 'x' })], new Map([['a', latest({ likes: 2, views: 5 })], ['b', latest({ likes: 2, views: 50 })]]));
    expect(tie[0]!.best).toBe('x');
  });
});

describe('averages', () => {
  it('averages per post only over posts that have the number, and says when there are too few to compare', () => {
    const rows = [row('a'), row('b'), row('c'), row('d', { platform: 'bluesky' })];
    const results = new Map([['a', latest({ likes: 3, views: 100 })], ['b', latest({ likes: 6, views: 300 })], ['c', latest({ likes: 0 })], ['d', latest({ likes: 1 })]]);
    const [threads, bluesky] = averages(rows, results, (s) => s.platform);
    expect(threads).toEqual({ key: 'threads', posts: 3, withReactions: 3, reactions: 3, withViews: 2, views: 200, enough: true });
    expect(bluesky).toMatchObject({ key: 'bluesky', posts: 1, reactions: 1, views: null, enough: false });
    expect(MIN_TO_COMPARE).toBe(3);
  });
});

describe('didntLand', () => {
  it('lists the fewest reactions first, only posts a day old with numbers, leaving out the best posts', () => {
    const rows = [
      row('low', { postId: 'a' }), row('mid', { postId: 'b' }), row('best', { postId: 'c' }),
      row('new', { postId: 'd', published_at: '2026-12-17T10:00:00Z' }), row('none', { postId: 'e' }),
    ];
    const results = new Map([['low', latest({ likes: 0, views: 2 })], ['mid', latest({ likes: 4 })], ['best', latest({ likes: 0, views: 1 })], ['new', latest({ likes: 0 })]]);
    expect(didntLand(rows, results, NOW, new Set(['best'])).map((f) => f.row.id)).toEqual(['low', 'mid']);
  });
});

describe('post kinds and links', () => {
  it('sorts post types into video, photo and words only', () => {
    expect(['video', 'reel_short', 'feed_image', 'carousel', 'text', 'thread', null].map(kindOf))
      .toEqual(['Video', 'Video', 'Photo', 'Photo', 'Words only', 'Words only', 'Words only']);
  });
  it('spots a web address in the words', () => {
    expect(hasLink('Join the waitlist at ownyourpost.io')).toBe(true);
    expect(hasLink('see https://example.test/a')).toBe(true);
    expect(hasLink('I built a goblin. It reads your mind.')).toBe(false);
  });
  it('knows which posts Own Your Post reads by itself', () => {
    expect(readsItself(row('a', { platform: 'x', confirmation: 'accepted_only' }))).toBe(true);
    expect(readsItself(row('a', { platform: 'x', confirmation: 'owner_marked', hand: true }))).toBe(false);
    expect(readsItself(row('a', { platform: 'tiktok' }))).toBe(false);
    expect(readsItself(row('a', { platform: 'bluesky', hand: true }))).toBe(true);
  });
});
