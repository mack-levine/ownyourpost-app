import { describe, expect, it } from 'vitest';
import type { Latest } from './results';
import { averages, complete, crossPosts, reactionsOf, didntLand, hasLink, kindOf, linked, MIN_TO_COMPARE, readsItself, settled, type WorkingRow } from './whats-working';

const row = (id: string, over: Partial<WorkingRow> = {}): WorkingRow => ({
  id, postId: 'p1', caption: 'Words', postType: 'text', platform: 'instagram', published_at: '2026-12-15T15:00:00Z', scheduled_at: null,
  permalink: null, confirmation: 'read_back', hand: false, campaign: null, ...over,
});
const latest = (values: Latest['values'], at = '2026-12-16T15:00:00Z'): Latest =>
  ({ values, at, source: 'Threads', fields: {}, times: Object.fromEntries(Object.keys(values).map((k) => [k, at])) });

describe('crossPosts', () => {
  it('puts each post that went to two or more platforms in one row, and names the platform with the most reactions', () => {
    const rows = [
      row('t', { platform: 'threads' }), row('b', { platform: 'bluesky' }), row('x', { platform: 'x' }),
      row('solo', { postId: 'p2', platform: 'threads' }),
    ];
    const results = new Map([
      ['t', latest({ likes: 11, comments: 10, shares: 6, views: 1283 })],
      ['b', latest({ likes: 0, comments: 1, shares: 0, saves: 0 })],
    ]);
    const out = crossPosts(rows, results);
    expect(out).toHaveLength(1);
    expect(out[0]!.best).toBe('t');
    expect(out[0]!.cells.map((c) => [c.platform, c.reactions, c.views, c.read])).toEqual([
      ['bluesky', 1, null, true], ['threads', 27, 1283, true], ['x', null, null, false],
    ]);
  });

  it('names no best platform while every platform has 0 reactions, and breaks a tie on views', () => {
    const none = crossPosts([row('a'), row('b', { platform: 'youtube' })],
      new Map([['a', latest({ likes: 0, comments: 0, views: 9 })], ['b', latest({ likes: 0, comments: 0 })]]));
    expect(none[0]!.best).toBeNull();
    const tie = crossPosts([row('a'), row('b', { platform: 'youtube' })],
      new Map([['a', latest({ likes: 2, comments: 0, views: 5 })], ['b', latest({ likes: 2, comments: 0, views: 50 })]]));
    expect(tie[0]!.best).toBe('b');
  });

  it('keeps two accounts on one platform apart, so the winner is the account that earned it', () => {
    const rows = [row('ig1', { handle: 'a' }), row('ig2', { handle: 'b' }), row('x', { platform: 'x' })];
    const results = new Map([
      ['ig1', latest({ likes: 1, comments: 0 })], ['ig2', latest({ likes: 100, comments: 0 })],
      ['x', latest({ likes: 20, comments: 0, shares: 0, saves: 0 })],
    ]);
    const out = crossPosts(rows, results)[0]!;
    expect(out.best).toBe('ig2');
    expect(out.cells.filter((c) => c.platform === 'instagram').map((c) => [c.handle, c.reactions])).toEqual([['a', 1], ['b', 100]]);
  });

  it('never totals partial reaction counts: a missing count is unknown, not 0', () => {
    const rows = [row('x', { platform: 'x' }), row('ig')];
    const results = new Map([['x', latest({ likes: 50 })], ['ig', latest({ likes: 1, comments: 0 })]]);
    const out = crossPosts(rows, results)[0]!;
    expect(out.cells.find((c) => c.platform === 'x')).toMatchObject({ reactions: null, partial: true });
    expect(out.best).toBe('ig');
    const x = { platform: 'x', postType: 'text' };
    expect(complete(x, { values: { likes: 1, comments: 0, shares: 0, saves: 0 }, fields: { likes: 'X: like_count' } })).toBe(true);
    expect(complete(x, { values: { likes: 50 }, fields: { likes: 'X: like_count' } })).toBe(false);
    expect(complete({ platform: 'youtube', postType: 'video' }, { values: { likes: 1, comments: 0 }, fields: { likes: 'YouTube: likeCount' } })).toBe(true);
  });
});

describe('complete', () => {
  const ig = { platform: 'instagram', postType: 'reel_short' };
  it('asks Instagram for all four counts when they came from its insights, and two when insights were refused', () => {
    const insights = { likes: 'Instagram: likes', comments: 'Instagram: comments', saves: 'Instagram: saved' };
    expect(complete(ig, { values: { likes: 10, comments: 2, saves: 4 }, fields: insights })).toBe(false); // shares missing
    expect(reactionsOf(ig, { values: { likes: 10, comments: 2, saves: 4 }, fields: insights, at: '', source: '', times: {} })).toBeNull();
    expect(complete(ig, { values: { likes: 10, comments: 2, shares: 1, saves: 4 }, fields: { ...insights, shares: 'Instagram: shares+reposts' } })).toBe(true);
    expect(complete(ig, { values: { likes: 10, comments: 2 }, fields: { likes: 'Instagram: like_count', comments: 'Instagram: comments_count' } })).toBe(true);
  });
  it('goes by where the likes came from, not by views kept from an older insights read', () => {
    expect(complete(ig, { values: { likes: 10, comments: 2, views: 300 }, fields: { likes: 'Instagram: like_count', comments: 'Instagram: comments_count', views: 'Instagram: views' } })).toBe(true);
  });
  it('asks Facebook for shares on posts but not on videos, and hand-typed numbers for likes and comments', () => {
    expect(complete({ platform: 'facebook_page', postType: 'story', media: 'video' }, { values: { likes: 1, comments: 0 }, fields: { likes: 'Facebook: reactions.summary.total_count' } })).toBe(true);
    expect(complete({ platform: 'facebook_page', postType: 'story', media: 'image' }, { values: { likes: 1, comments: 0 }, fields: { likes: 'Facebook: reactions.summary.total_count' } })).toBe(false);
    const f = { likes: 'Facebook: reactions.summary.total_count', comments: 'Facebook: comments.summary.total_count' };
    expect(complete({ platform: 'facebook_page', postType: 'feed_image' }, { values: { likes: 1, comments: 0 }, fields: f })).toBe(false);
    expect(complete({ platform: 'facebook_page', postType: 'video' }, { values: { likes: 1, comments: 0 }, fields: f })).toBe(true);
    expect(complete({ platform: 'x', postType: 'text' }, { values: { likes: 3, comments: 1 }, fields: {} })).toBe(true);
    expect(complete({ platform: 'x', postType: 'text' }, { values: { likes: 3 }, fields: {} })).toBe(false);
  });
});

describe('averages', () => {
  it('averages per post only over posts that have the numbers, and says when there are too few to compare', () => {
    const rows = [row('a'), row('b'), row('c'), row('d', { platform: 'youtube' }), row('e')];
    const results = new Map([
      ['a', latest({ likes: 3, comments: 0, views: 100 })], ['b', latest({ likes: 6, comments: 0, views: 300 })],
      ['c', latest({ likes: 0, comments: 0 })], ['d', latest({ likes: 1, comments: 0 })], ['e', latest({ saves: 0 })],
    ]);
    const [instagram, youtube] = averages(rows, results, (s) => s.platform);
    expect(instagram).toEqual({ key: 'instagram', posts: 4, withReactions: 3, reactions: 3, withViews: 2, views: 200, enough: true });
    expect(youtube).toMatchObject({ key: 'youtube', posts: 1, reactions: 1, views: null, enough: false });
    expect(MIN_TO_COMPARE).toBe(3);
  });
});

describe('didntLand', () => {
  it('lists the fewest reactions first, only counts read a day after posting, leaving out the best posts', () => {
    const rows = [
      row('low', { postId: 'a' }), row('mid', { postId: 'b' }), row('best', { postId: 'c' }),
      row('new', { postId: 'd', published_at: '2026-12-17T10:00:00Z' }), row('none', { postId: 'e' }),
      row('part', { postId: 'g' }),
    ];
    const results = new Map([
      ['low', latest({ likes: 0, comments: 0, views: 2 })], ['mid', latest({ likes: 4, comments: 0 })], ['best', latest({ likes: 0, comments: 0, views: 1 })],
      ['new', latest({ likes: 0, comments: 0 }, '2026-12-17T11:00:00Z')], ['part', latest({ saves: 0 })],
    ]);
    const stale = row('stale', { postId: 'f' }); // two days old, but last read an hour after it went out
    results.set('stale', latest({ likes: 0, comments: 0 }, '2026-12-15T16:00:00Z'));
    expect(didntLand([...rows, stale], results, new Set(['best'])).map((f) => f.row.id)).toEqual(['low', 'mid']);
  });

  it('does not count likes read an hour in as settled just because views were read later', () => {
    const r: Latest = { values: { likes: 0, comments: 0, views: 40 }, at: '2026-12-16T15:00:00Z', source: 'Instagram', fields: {},
      times: { likes: '2026-12-15T16:00:00Z', comments: '2026-12-16T15:00:00Z', views: '2026-12-16T15:00:00Z' } };
    expect(settled(row('a'), r)).toBe(false);
    expect(didntLand([row('a')], new Map([['a', r]]))).toEqual([]);
    expect(settled(row('a'), { ...r, times: { likes: '2026-12-16T15:00:00Z', comments: '2026-12-16T15:00:00Z' } })).toBe(true);
  });
});

describe('post kinds and links', () => {
  it('sorts post types into video, story, photo and words only', () => {
    expect(['video', 'reel_short', 'story', 'document', 'feed_image', 'carousel', 'text', 'thread', null].map((t) => kindOf(t)))
      .toEqual(['Video', 'Video', 'Story', 'Document', 'Photo', 'Photo', 'Words only', 'Words only', 'Words only']);
    expect(kindOf('pin', 'video')).toBe('Video');
    expect(kindOf('pin', 'image')).toBe('Photo');
    expect(kindOf('story', 'video')).toBe('Story');
  });
  it('spots a web address in the words', () => {
    expect(hasLink('Join the waitlist at ownyourpost.io')).toBe(true);
    expect(hasLink('see https://example.test/a')).toBe(true);
    expect(hasLink('I built a goblin. It reads your mind.')).toBe(false);
    expect(linked({ caption: 'A new mug', link: 'https://example.test/mug' })).toBe(true);
    expect(linked({ caption: 'A new mug', link: null })).toBe(false);
  });
  it('knows which posts Own Your Post reads by itself', () => {
    expect(readsItself(row('a', { platform: 'x', confirmation: 'accepted_only' }))).toBe(true);
    expect(readsItself(row('a', { platform: 'x', confirmation: 'owner_marked', hand: true }))).toBe(false);
    expect(readsItself(row('a', { platform: 'tiktok' }))).toBe(false);
    expect(readsItself(row('a', { platform: 'bluesky', hand: true }))).toBe(true);
  });
});

describe('mediaOf', () => {
  it('names a post video if any file is a video, photo if any is a picture', async () => {
    const { mediaOf } = await import('./results-media');
    expect(mediaOf([{ mime: 'image/jpeg' }, { mime: 'video/mp4' }])).toBe('video');
    expect(mediaOf([{ mime: 'image/png' }])).toBe('image');
    expect(mediaOf([])).toBeNull();
    expect(mediaOf(null)).toBeNull();
  });
});
