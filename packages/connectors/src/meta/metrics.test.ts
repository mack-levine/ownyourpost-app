// Contract tests: post numbers from Instagram, Facebook Pages and Threads against doc-shaped fakes. No network.
// Every number must come from a named platform field; anything the platform leaves out stays missing.
import { describe, expect, it } from 'vitest';
import type { MetricValue, TargetInput } from '../types';
import { FacebookPageConnector } from './facebook';
import { FakeFacebook } from './fake-facebook';
import { FakeInstagram } from './fake-instagram';
import { FakeThreads } from './fake-threads';
import { GraphError } from './graph';
import { InstagramConnector } from './instagram';
import { ThreadsConnector } from './threads';

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const creds = { accountId: 'a', accessToken: async () => 'unused' };
const photo = { assetId: 'a1', specKey: 'original', url: 'https://storage.example.test/1.jpg?token=t', mime: 'image/jpeg', width: 1080, height: 1350, bytes: 400_000 };
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 9_000_000, durationMs: 20_000 };
const target = (extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'feed_image', caption: 'Hello', overrides: {}, media: [photo], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});
const byMetric = (list: MetricValue[] | undefined) => Object.fromEntries((list ?? []).map((m) => [m.metric, { value: m.value, field: m.sourceField }]));
const posted = async (p: Promise<{ ok: boolean; platformPostId?: string }>) => {
  const r = await p;
  if (!r.ok || !r.platformPostId) throw new Error('publish failed');
  return r.platformPostId;
};

describe('Instagram post numbers', () => {
  const setup = () => {
    const api = new FakeInstagram(undefined, undefined, () => NOW);
    const conn = new InstagramConnector({ sessions: async () => ({ userId: api.userId, accessToken: api.token }), fetch: api.fetch, now: () => NOW, sleep: async () => {} });
    return { api, conn };
  };

  it('reads views, reach, likes, comments, shares and saves from the post insights', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target()));
    api.insights.numbers.set(id, { views: 900, reach: 610, likes: 40, comments: 6, shares: 3, reposts: 2, saved: 9 });
    const m = await conn.fetchPostMetrics(creds, [id]);
    expect(byMetric(m[id])).toEqual({
      views: { value: 900, field: 'views' }, reach: { value: 610, field: 'reach' }, likes: { value: 40, field: 'likes' },
      comments: { value: 6, field: 'comments' }, shares: { value: 5, field: 'shares+reposts' }, saves: { value: 9, field: 'saved' },
    });
    const call = api.calls.find((c) => c.step === 'insights')!;
    expect(call.params.metric).toBe('views,reach,likes,comments,shares,saved,reposts');
  });

  it('leaves a number missing when Instagram leaves it out, and adds shares only with both parts', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target()));
    api.insights.numbers.set(id, { likes: 4, shares: 1 });
    const m = byMetric((await conn.fetchPostMetrics(creds, [id]))[id]);
    expect(m.likes).toEqual({ value: 4, field: 'likes' });
    expect(m.views!.value).toBeNull();
    expect(m.shares!.value).toBeNull();
  });

  it('falls back to like and comment counts when insights are not allowed, and asks for insights only once', async () => {
    const { api, conn } = setup();
    const a = await posted(conn.publish(creds, target()));
    const b = await posted(conn.publish(creds, target({ caption: 'Two' })));
    api.insights.granted = false;
    api.counts.set(a, { like_count: 12, comments_count: 3 });
    api.counts.set(b, { comments_count: 1 }); // likes hidden by the owner
    const m = await conn.fetchPostMetrics(creds, [a, b]);
    expect(byMetric(m[a])).toEqual({ likes: { value: 12, field: 'like_count' }, comments: { value: 3, field: 'comments_count' } });
    expect(byMetric(m[b])).toEqual({ likes: { value: null, field: 'like_count' }, comments: { value: 1, field: 'comments_count' } });
    expect(api.calls.filter((c) => c.step === 'insights')).toHaveLength(1);
  });

  it('reads a Reel the same way, skips a container that never became a post, and leaves out a deleted post', async () => {
    const { api, conn } = setup();
    const reel = await posted(conn.publish(creds, target({ postType: 'reel_short', media: [video] })));
    api.insights.numbers.set(reel, { views: 5000, reach: 3000, likes: 1, comments: 0, shares: 0, reposts: 0, saved: 0 });
    const before = api.calls.length;
    const m = await conn.fetchPostMetrics(creds, [reel, 'container:c99', 'p404']);
    expect(Object.keys(m)).toEqual([reel]);
    expect(byMetric(m[reel]).comments).toEqual({ value: 0, field: 'comments' });
    // Only reads: no container was checked, let alone published.
    expect(api.calls.slice(before).map((c) => c.step)).toEqual(['insights', 'insights']);
  });

  it('throws a rate limit or a dead sign-in for the whole account', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target()));
    api.fail('insights', { status: 400, body: { error: { message: 'Application request limit reached', type: 'OAuthException', code: 4 } } });
    await expect(conn.fetchPostMetrics(creds, [id])).rejects.toBeInstanceOf(GraphError);
    const dead = new InstagramConnector({ sessions: async () => ({ userId: api.userId, accessToken: 'old' }), fetch: api.fetch, now: () => NOW });
    await expect(dead.fetchPostMetrics(creds, [id])).rejects.toMatchObject({ code: 190 });
  });
});

describe('Facebook post numbers', () => {
  const setup = () => {
    const api = new FakeFacebook(undefined, () => NOW);
    const conn = new FacebookPageConnector({ sessions: async () => ({ pageId: api.pageId, accessToken: api.pageToken }), fetch: api.fetch, now: () => NOW });
    return { api, conn };
  };

  it('reads reactions, comments and shares from the post, and views and reach from its insights', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target({ postType: 'text', media: [] })));
    api.counts.set(id, { reactions: 31, comments: 4, shares: 2 });
    api.insights.numbers.set(id, { post_media_view: 1200, post_total_media_view_unique: 800 });
    const m = await conn.fetchPostMetrics(creds, [id]);
    expect(byMetric(m[id])).toEqual({
      likes: { value: 31, field: 'reactions.summary.total_count' }, comments: { value: 4, field: 'comments.summary.total_count' },
      shares: { value: 2, field: 'shares.count' }, views: { value: 1200, field: 'post_media_view' }, reach: { value: 800, field: 'post_total_media_view_unique' },
    });
    expect(api.calls.find((c) => c.step === 'insights')!.params.metric).toBe('post_media_view,post_total_media_view_unique');
  });

  it('keeps shares missing when Facebook leaves the field out, and skips insights once refused', async () => {
    const { api, conn } = setup();
    const a = await posted(conn.publish(creds, target({ postType: 'text', media: [], caption: 'One' })));
    const b = await posted(conn.publish(creds, target({ postType: 'text', media: [], caption: 'Two' })));
    api.counts.set(a, { reactions: 1, comments: 0 });
    api.insights.granted = false;
    const m = await conn.fetchPostMetrics(creds, [a, b]);
    expect(byMetric(m[a])).toEqual({
      likes: { value: 1, field: 'reactions.summary.total_count' }, comments: { value: 0, field: 'comments.summary.total_count' }, shares: { value: null, field: 'shares.count' },
    });
    expect(byMetric(m[b]).likes!.value).toBeNull();
    expect(api.calls.filter((c) => c.step === 'insights')).toHaveLength(1);
  });

  it('reads only reactions and comments on a Reel, and leaves out a post Facebook no longer has', async () => {
    const { api, conn } = setup();
    const reel = await posted(conn.publish(creds, target({ postType: 'reel_short', media: [video] })));
    api.counts.set(reel, { reactions: 7, comments: 2 });
    const m = await conn.fetchPostMetrics(creds, [reel, `${api.pageId}_999`]);
    expect(Object.keys(m)).toEqual([reel]);
    expect(byMetric(m[reel])).toEqual({ likes: { value: 7, field: 'reactions.summary.total_count' }, comments: { value: 2, field: 'comments.summary.total_count' } });
    expect(api.calls.some((c) => c.step === 'insights')).toBe(false);
  });

  it('throws when Facebook limits the Page', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target({ postType: 'text', media: [] })));
    api.fail('read', { status: 400, body: { error: { message: 'There have been too many calls to this Page account.', type: 'OAuthException', code: 80001 } } });
    await expect(conn.fetchPostMetrics(creds, [id])).rejects.toMatchObject({ code: 80001 });
    expect(conn.classifyError({ thrown: new GraphError(400, 80001, null, 'OAuthException', '', false, new Headers()) }).class).toBe('retryable');
  });
});

describe('Threads post numbers', () => {
  const setup = () => {
    const api = new FakeThreads(undefined, undefined, () => NOW);
    const conn = new ThreadsConnector({ sessions: async () => ({ userId: api.userId, accessToken: api.token }), fetch: api.fetch, now: () => NOW, sleep: async () => {} });
    return { api, conn };
  };

  it('reads views, likes, replies and shares from the post insights', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target({ postType: 'text', media: [] })));
    api.insights.numbers.set(id, { views: 300, likes: 12, replies: 3, reposts: 1, quotes: 1, shares: 2 });
    const m = await conn.fetchPostMetrics(creds, [id]);
    expect(byMetric(m[id])).toEqual({
      views: { value: 300, field: 'views' }, likes: { value: 12, field: 'likes' }, comments: { value: 3, field: 'replies' },
      shares: { value: 4, field: 'reposts+quotes+shares' },
    });
  });

  it('keeps shares missing unless all three parts come back, and leaves out a deleted post', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target({ postType: 'text', media: [] })));
    api.insights.numbers.set(id, { likes: 2, reposts: 1 });
    const m = await conn.fetchPostMetrics(creds, [id, 'p404']);
    expect(Object.keys(m)).toEqual([id]);
    expect(byMetric(m[id]).shares!.value).toBeNull();
  });

  it('throws when the sign-in may not read insights: Threads has nowhere else to read them', async () => {
    const { api, conn } = setup();
    const id = await posted(conn.publish(creds, target({ postType: 'text', media: [] })));
    api.insights.granted = false;
    await expect(conn.fetchPostMetrics(creds, [id])).rejects.toMatchObject({ code: 10 });
    expect(conn.classifyError({ thrown: new GraphError(403, 10, null, 'OAuthException', '', false, new Headers()) })).toMatchObject({ class: 'user_fixable', code: 'threads.permission_missing' });
  });
});
