// Contract tests: the Threads connector and sign-in against a doc-shaped fake Threads API. No network.
import { describe, expect, it } from 'vitest';
import { captionHash } from '../hash';
import type { TargetInput } from '../types';
import { FakeThreads } from './fake-threads';
import { GraphError } from './graph';
import { ThreadsConnector } from './threads';
import { renewThreadsToken, THREADS_RENEW_BELOW_MS, threadsAuthorizeUrl, threadsNeedsRenewal, threadsSignIn, type ThreadsTokens } from './threads-oauth';

const NOW = Date.UTC(2026, 10, 10, 15, 0);
const DAY = 86_400_000;
const REDIRECT = 'https://app.example.test/api/connect/threads/callback';

function setup() {
  const api = new FakeThreads(undefined, undefined, () => NOW);
  const slept: number[] = [];
  const conn = new ThreadsConnector({
    sessions: async () => ({ userId: api.userId, accessToken: api.token }),
    fetch: api.fetch, now: () => NOW, sleep: async (ms) => { slept.push(ms); },
  });
  const creds = { accountId: 'acct-1', accessToken: async () => 'unused' };
  return { api, conn, creds, slept };
}

const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'acct-1', postType: 'text', caption, overrides: {}, media: [], disclosure: {},
  scheduledAt: new Date(NOW).toISOString(), ...extra,
});
const photo = (n: number) => ({
  assetId: `a${n}`, specKey: 'threads.image', url: `https://storage.example.test/signed/${n}.jpg?token=t${n}`, mime: 'image/jpeg', width: 1080, height: 1350, bytes: 400_000,
});
const window = { windowStart: new Date(NOW - 3_600_000).toISOString(), windowEnd: new Date(NOW + 3_600_000).toISOString() };

describe('Threads sign-in', () => {
  it('builds the approval address with only the two scopes it needs', () => {
    const u = new URL(threadsAuthorizeUrl('123456', REDIRECT, 'state-1'));
    expect(u.origin + u.pathname).toBe('https://threads.com/oauth/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: '123456', redirect_uri: REDIRECT, scope: 'threads_basic,threads_content_publish,threads_manage_replies,threads_manage_insights', response_type: 'code', state: 'state-1',
    });
  });

  it('trades the code for a 60-day token and reads the account, keeping the id exact', async () => {
    const { api } = setup();
    const t = await threadsSignIn({ appId: '123456', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1#_', fetch: api.fetch, now: () => NOW });
    expect(t).toEqual({ userId: '17841405793187218', username: 'pinehillpottery', accessToken: 'long-1', expiresAt: NOW + 60 * DAY, obtainedAt: NOW });
    expect(JSON.stringify(t)).not.toContain(api.appSecret);
    expect(api.calls.map((c) => c.step)).toEqual(['token', 'exchange', 'me']);
  });

  it('a wrong code or secret is refused', async () => {
    const { api } = setup();
    await expect(threadsSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'old', fetch: api.fetch })).rejects.toBeInstanceOf(GraphError);
    await expect(threadsSignIn({ appId: '1', appSecret: 'wrong', redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch })).rejects.toThrow(/Invalid authorization code/);
  });

  it('renews only a token that is a day old, still valid and in its last stretch', async () => {
    const { api } = setup();
    const t: ThreadsTokens = { userId: api.userId, username: api.username, accessToken: 'long-1', obtainedAt: NOW - 20 * DAY, expiresAt: NOW + 40 * DAY };
    expect(threadsNeedsRenewal(t, NOW)).toBe(true);
    expect(threadsNeedsRenewal({ ...t, obtainedAt: NOW - 3_600_000 }, NOW)).toBe(false);
    expect(threadsNeedsRenewal({ ...t, expiresAt: NOW + THREADS_RENEW_BELOW_MS + DAY }, NOW)).toBe(false);
    expect(threadsNeedsRenewal({ ...t, expiresAt: NOW - 1 }, NOW)).toBe(false);
    const fresh = await renewThreadsToken(t, { fetch: api.fetch, now: () => NOW });
    expect(fresh).toEqual({ ...t, accessToken: api.token, obtainedAt: NOW, expiresAt: NOW + 60 * DAY });
    expect(fresh.accessToken).not.toBe('long-1');
  });
});

describe('Threads publishing', () => {
  it('posts words in two steps and returns the live link', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Mail day!\r\n\r\npinehillpottery.com/join'));
    expect(r).toEqual({ ok: true, platformPostId: api.posts[0]!.id, permalink: api.posts[0]!.permalink, state: 'published' });
    expect(api.posts[0]!.text).toBe('Mail day!\n\npinehillpottery.com/join');
    expect(api.calls.map((c) => c.step)).toEqual(['create', 'status', 'publish', 'read']);
  });

  it('a publish answer with no post id is "may be up", never a success with no id', async () => {
    const { api, conn, creds } = setup();
    api.fail('publish', { status: 200, body: {}, afterWrite: true });
    expect(await conn.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { code: 'threads.no_post_id', mayHavePublished: true } });
  });

  it('waits for a container that is still being prepared', async () => {
    const { api, conn, creds, slept } = setup();
    api.containerStatuses = ['IN_PROGRESS', 'IN_PROGRESS', 'FINISHED'];
    expect((await conn.publish(creds, target('Hello'))).ok).toBe(true);
    expect(slept).toEqual([1000, 2000]);
  });

  it('never publishes a container that did not finish preparing: it tries again later instead', async () => {
    const { api, conn, creds, slept } = setup();
    api.containerStatuses = ['IN_PROGRESS'];
    expect(await conn.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { class: 'retryable', code: 'threads.server_error', mayHavePublished: false } });
    expect(slept).toEqual([1000, 2000, 3000, 4000, 5000, 5000, 5000, 5000]);
    api.fail('status', { status: 200, body: { id: 'c9' } });
    api.containerStatuses = ['SOMETHING_NEW'];
    expect(await conn.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    expect(api.calls.some((c) => c.step === 'publish')).toBe(false);
    expect(api.posts).toHaveLength(0);
  });

  it('looks through every page before saying a post is not there', async () => {
    const { api, conn, creds } = setup();
    for (const text of ['one', 'two', 'three', 'four', 'five']) await conn.publish(creds, target(text));
    api.pageSize = 2;
    api.calls.length = 0;
    expect(await conn.findExisting(creds, { captionHash: captionHash('one'), ...window })).toMatchObject({ platformPostId: api.posts[4]!.id });
    expect(api.calls.filter((c) => c.step === 'list')).toHaveLength(3);
    expect(await conn.findExisting(creds, { captionHash: captionHash('never posted'), ...window })).toBeNull();
  });

  it('an answer it cannot read, or too many pages, is "still unknown", never "not there"', async () => {
    const { api, conn, creds } = setup();
    await conn.publish(creds, target('Mail day!'));
    api.fail('list', { status: 200, body: {} });
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toThrow(/shape/);
    api.fail('list', { status: 500, body: {} });
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toBeInstanceOf(GraphError);
    api.fail('list', { status: 200, body: { data: [{}] } });
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toThrow(/could not read/);
    api.fail('list', { status: 200, body: { data: [{ id: 'p1', text: 42 }] } });
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toThrow(/could not read/);
    api.fail('list', { status: 200, body: { data: [{ id: 'p77' }], paging: { next: 'https://graph.threads.com/next' } } });
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toThrow(/more posts but not how/);
    // A repost or bare photo has no words: a real entry that is simply not ours.
    api.fail('list', { status: 200, body: { data: [{ id: 'p77' }], paging: { cursors: {} } } });
    expect(await conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).toBeNull();
    for (let i = 0; i < 12; i++) await conn.publish(creds, target(`filler ${i}`));
    api.pageSize = 1;
    await expect(conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).rejects.toThrow(/more posts/);
  });

  it('a container Threads could not prepare is a post to fix, and nothing went up', async () => {
    const { api, conn, creds } = setup();
    api.containerStatuses = ['ERROR'];
    const r = await conn.publish(creds, target('Hello'));
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'threads.invalid_post', mayHavePublished: false } });
    expect(api.posts).toHaveLength(0);
  });

  it('posts one photo with its words and alt text, passing the signed address through', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Mail day!\r\npinehillpottery.com', { postType: 'feed_image', media: [photo(1)], overrides: { altText: 'A stack of letters' } }));
    expect(r).toEqual({ ok: true, platformPostId: api.posts[0]!.id, permalink: api.posts[0]!.permalink, state: 'published' });
    expect(api.calls.map((c) => c.step)).toEqual(['create', 'status', 'publish', 'read']);
    expect([...api.containers.values()]).toEqual([expect.objectContaining({
      mediaType: 'IMAGE', imageUrl: photo(1).url, text: 'Mail day!\npinehillpottery.com', altText: 'A stack of letters', isCarouselItem: false,
    })]);
    expect(api.posts[0]).toMatchObject({ media_type: 'IMAGE', text: 'Mail day!\npinehillpottery.com' });
  });

  it('leaves alt text and words off when there are none', async () => {
    const { api, conn, creds } = setup();
    expect((await conn.publish(creds, target('', { postType: 'feed_image', media: [photo(1)], overrides: { altText: '  ' } }))).ok).toBe(true);
    const [c] = [...api.containers.values()];
    expect(c).not.toHaveProperty('altText');
    expect(c!.text).toBe('');
    expect(api.posts[0]).not.toHaveProperty('text');
  });

  it('posts a carousel: one item per photo in order, each ready before the carousel is made', async () => {
    const { api, conn, creds } = setup();
    const media = [photo(1), photo(2), photo(3)];
    const r = await conn.publish(creds, target('Three letters', { postType: 'carousel', media, overrides: { altText: ['First', '', 'Third'] } }));
    expect(r).toMatchObject({ ok: true, platformPostId: api.posts[0]!.id, state: 'published' });
    expect(api.calls.map((c) => c.step)).toEqual(['create', 'create', 'create', 'status', 'status', 'status', 'create', 'status', 'publish', 'read']);
    const [i1, i2, i3, carousel] = [...api.containers.entries()];
    expect([i1!, i2!, i3!].map(([, c]) => [c.mediaType, c.isCarouselItem, c.imageUrl, c.altText, c.text]))
      .toEqual([['IMAGE', true, photo(1).url, 'First', ''], ['IMAGE', true, photo(2).url, undefined, ''], ['IMAGE', true, photo(3).url, 'Third', '']]);
    expect(carousel![1]).toMatchObject({ mediaType: 'CAROUSEL', text: 'Three letters', children: [i1![0], i2![0], i3![0]], isCarouselItem: false });
    expect(carousel![1]).not.toHaveProperty('altText');
    expect(api.posts[0]).toMatchObject({ media_type: 'CAROUSEL_ALBUM', children: [i1![0], i2![0], i3![0]] });
  });

  it('a single alt text string goes on the first photo of a carousel only', async () => {
    const { api, conn, creds } = setup();
    expect((await conn.publish(creds, target('Two', { postType: 'carousel', media: [photo(1), photo(2)], overrides: { altText: 'Front' } }))).ok).toBe(true);
    expect([...api.containers.values()].map((c) => c.altText)).toEqual(['Front', undefined, undefined]);
  });

  it('a carousel photo Threads could not prepare stops the post before the carousel is made', async () => {
    const { api, conn, creds } = setup();
    api.brokenImages.add(photo(2).url);
    const r = await conn.publish(creds, target('Two', { postType: 'carousel', media: [photo(1), photo(2)] }));
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'threads.invalid_post', mayHavePublished: false } });
    expect([...api.containers.values()].some((c) => c.mediaType === 'CAROUSEL')).toBe(false);
    expect(api.calls.some((c) => c.step === 'publish')).toBe(false);
    expect(api.posts).toHaveLength(0);
  });

  it('a carousel item still being prepared is "try again shortly", with nothing posted', async () => {
    const { api, conn, creds, slept } = setup();
    api.containerStatuses = ['IN_PROGRESS'];
    const r = await conn.publish(creds, target('Two', { postType: 'carousel', media: [photo(1), photo(2)] }));
    expect(r).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    expect(api.posts).toHaveLength(0);
    expect(slept.reduce((a, b) => a + b, 0)).toBe(30_000);
  });

  it('one post never waits more than a minute in all, however many photos it has', async () => {
    const { api, conn, creds, slept } = setup();
    api.containerStatuses = [...Array(6).fill('IN_PROGRESS'), 'FINISHED']; // each container: 20 seconds
    const r = await conn.publish(creds, target('Three', { postType: 'carousel', media: [photo(1), photo(2), photo(3)] }));
    expect(r).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    expect(slept.reduce((a, b) => a + b, 0)).toBe(60_000);
    expect(api.calls.some((c) => c.step === 'publish')).toBe(false);
  });

  const video = { ...photo(9), url: 'https://storage.example.test/signed/9.mp4?token=t9', mime: 'video/mp4', durationMs: 10_000 };

  it('posts one video that Threads prepares within the run', async () => {
    const { api, conn, creds } = setup();
    api.containerStatuses = ['IN_PROGRESS', 'FINISHED'];
    const r = await conn.publish(creds, target('Night lights', { postType: 'video', media: [video] }));
    expect(r).toMatchObject({ ok: true, platformPostId: api.posts[0]!.id, state: 'published' });
    expect([...api.containers.values()]).toEqual([expect.objectContaining({ mediaType: 'VIDEO', videoUrl: video.url, text: 'Night lights' })]);
    expect(api.posts[0]).toMatchObject({ media_type: 'VIDEO' });
  });

  it('a video still being prepared is handed back as processing, then published by getStatus once ready, once', async () => {
    const { api, conn, creds, slept } = setup();
    api.containerStatuses = ['IN_PROGRESS'];
    const r = await conn.publish(creds, target('Night lights', { postType: 'video', media: [video] }));
    expect(r).toEqual({ ok: true, platformPostId: expect.stringMatching(/^container:c\d+$/), state: 'processing' });
    expect(slept.reduce((a, b) => a + b, 0)).toBe(30_000);
    expect(api.posts).toHaveLength(0);
    const pid = r.ok ? r.platformPostId! : '';
    expect(await conn.getStatus(creds, pid)).toEqual({ state: 'processing' });
    expect(await conn.readBack(creds, pid)).toBeNull();
    api.containerStatuses = ['FINISHED'];
    const done = await conn.getStatus(creds, pid);
    expect(done).toMatchObject({ state: 'published', platformPostId: api.posts[0]!.id, permalink: api.posts[0]!.permalink });
    expect(api.posts).toHaveLength(1);
    // Asked again, the container reports PUBLISHED: nothing is sent twice.
    expect(await conn.getStatus(creds, pid)).toEqual({ state: 'published' });
    expect(await conn.readBack(creds, pid)).toEqual({});
    expect(api.posts).toHaveLength(1);
  });

  it('a video Threads could not prepare fails without posting', async () => {
    const { api, conn, creds } = setup();
    api.containerStatuses = ['IN_PROGRESS'];
    const r = await conn.publish(creds, target('Night lights', { postType: 'video', media: [video] }));
    api.containerStatuses = ['ERROR'];
    expect(await conn.getStatus(creds, r.ok ? r.platformPostId! : '')).toMatchObject({ state: 'failed', error: { mayHavePublished: false } });
    expect(api.posts).toHaveLength(0);
  });

  it('refuses a video mixed with photos instead of posting without it', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Hello', { postType: 'carousel', media: [photo(1), video] }));
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'threads.no_video', mayHavePublished: false } });
    expect(api.calls).toHaveLength(0);
  });

  it('refuses more photos than a carousel takes before making any container', async () => {
    const { api, conn, creds } = setup();
    const media = Array.from({ length: 21 }, (_, i) => photo(i + 1));
    expect(conn.validate(target('Many', { postType: 'carousel', media })).map((v) => v.code)).toContain('media.too_many');
    expect(await conn.publish(creds, target('Many', { postType: 'carousel', media }))).toMatchObject({ ok: false, error: { code: 'threads.too_many_photos' } });
    expect(api.calls).toHaveLength(0);
  });

  it('checks photos only against limits Threads refuses for, so wide or narrow photos are not re-rendered', () => {
    const { conn } = setup();
    expect(conn.validate(target('Hi', { postType: 'feed_image', media: [{ ...photo(1), width: 2048, height: 1536, bytes: 1_000_000 }] }))).toEqual([]);
    expect(conn.validate(target('Hi', { postType: 'feed_image', media: [{ ...photo(1), width: 200, height: 200 }] }))).toEqual([]);
    expect(conn.validate(target('Hi', { postType: 'carousel', media: [photo(1), photo(2)] }))).toEqual([]);
    expect(conn.validate(target('Hi', { postType: 'feed_image', media: [{ ...photo(1), bytes: 9_000_000 }] })).map((v) => v.code)).toEqual(['media.too_large']);
    expect(conn.validate(target('Hi', { postType: 'feed_image', media: [{ ...photo(1), mime: 'image/webp' }] })).map((v) => v.code)).toEqual(['media.format']);
    expect(conn.validate(target('Hi', { postType: 'carousel', media: [photo(1)] })).map((v) => v.code)).toEqual(['media.too_few']);
  });

  it('a lost answer to a photo post may have posted, and the post is then found by its words', async () => {
    const { api, conn, creds } = setup();
    api.fail('publish', { status: 0, throw: true, afterWrite: true });
    expect(await conn.publish(creds, target('Photo day', { postType: 'carousel', media: [photo(1), photo(2)] }))).toMatchObject({ ok: false, error: { code: 'threads.response_lost', mayHavePublished: true } });
    expect(api.posts).toHaveLength(1);
    expect(await conn.findExisting(creds, { captionHash: captionHash('Photo day'), ...window })).toEqual({ platformPostId: api.posts[0]!.id, permalink: api.posts[0]!.permalink });
  });

  it('a photo post with no words is never reported as "not there", since it cannot be told apart', async () => {
    const { api, conn, creds } = setup();
    await expect(conn.findExisting(creds, { captionHash: captionHash(''), ...window })).rejects.toThrow(/no words/);
    expect(api.calls).toHaveLength(0);
  });

  it('a failure before the publish step did not post', async () => {
    const { api, conn, creds } = setup();
    api.fail('create', { status: 500, body: { error: { message: 'An unknown error occurred', type: 'OAuthException', code: 1 } } });
    expect(await conn.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { class: 'retryable', code: 'threads.server_error', mayHavePublished: false } });
    api.fail('status', { status: 0, throw: true });
    expect(await conn.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { code: 'threads.network', mayHavePublished: false } });
    expect(api.posts).toHaveLength(0);
  });

  it('a lost answer to the publish step may have posted, and the post is then found by its words', async () => {
    const { api, conn, creds } = setup();
    api.fail('publish', { status: 0, throw: true });
    expect(await conn.publish(creds, target('Mail day!'))).toMatchObject({ ok: false, error: { code: 'threads.response_lost', mayHavePublished: true } });
    expect(await conn.findExisting(creds, { captionHash: captionHash('Mail day!'), ...window })).toBeNull();

    api.fail('publish', { status: 500, body: { error: { message: 'Server error', code: 2 } }, afterWrite: true });
    expect(await conn.publish(creds, target('Mail day!\r\nSecond line'))).toMatchObject({ ok: false, error: { code: 'threads.server_error_maybe_posted', mayHavePublished: true } });
    const found = await conn.findExisting(creds, { captionHash: captionHash('Mail day!\r\nSecond line'), ...window });
    expect(found).toEqual({ platformPostId: api.posts[0]!.id, permalink: api.posts[0]!.permalink });
  });

  it('a post that went up still counts when its link cannot be read', async () => {
    const { api, conn, creds } = setup();
    api.fail('read', { status: 500, body: {} });
    const r = await conn.publish(creds, target('Hello'));
    expect(r).toEqual({ ok: true, platformPostId: api.posts[0]!.id, state: 'published' });
  });

  it('an expired or revoked token means connect again, for the whole account', async () => {
    const { api, creds } = setup();
    const conn2 = new ThreadsConnector({ sessions: async () => ({ userId: api.userId, accessToken: 'revoked-token' }), fetch: api.fetch });
    expect(await conn2.publish(creds, target('Hello'))).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'threads.token_expired', affectsAccount: true, platformCode: '190/463' } });
    expect((await conn2.getStatus(creds, 'p1')).state).toBe('processing');
  });

  it('sorts rate limits, blocks, permission and unknown answers', async () => {
    const { api, conn, creds } = setup();
    const answer = async (status: number, error: Record<string, unknown>, headers?: Record<string, string>) => {
      api.fail('create', { status, body: { error }, ...(headers ? { headers } : {}) });
      const r = await conn.publish(creds, target('Hello'));
      return r.ok ? null : r.error;
    };
    expect(await answer(400, { code: 4, message: 'Application request limit reached' }, { 'retry-after': '120' })).toMatchObject({ class: 'retryable', code: 'threads.rate_limited', retryAfterMs: 120_000 });
    expect(await answer(400, { code: 368, message: 'Temporarily blocked' })).toMatchObject({ class: 'policy_hold', code: 'threads.blocked', affectsAccount: true });
    expect(await answer(400, { code: 10, message: 'Application does not have permission' })).toMatchObject({ class: 'user_fixable', code: 'threads.permission_missing', affectsAccount: true });
    expect(await answer(400, { code: 100, message: 'Param text must be at most 500 characters long.' })).toMatchObject({ class: 'user_fixable', code: 'threads.invalid_post' });
    expect(await answer(403, { code: 9999, message: 'Something new' })).toMatchObject({ class: 'permanent', code: 'threads.unknown', platformCode: '9999' });
    expect(api.posts).toHaveLength(0);
  });

  it('checks length the way Threads counts it, before posting', () => {
    const { conn } = setup();
    expect(conn.validate(target('a'.repeat(500)))).toEqual([]);
    expect(conn.validate(target('a'.repeat(501))).some((v) => v.severity === 'error')).toBe(true);
    expect(conn.validate(target('📬'.repeat(126))).some((v) => v.severity === 'error')).toBe(true);
  });

  it('reads back, and deletes, a post by its id', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Hello'));
    if (!r.ok) throw new Error('expected a post');
    expect(await conn.readBack(creds, r.platformPostId)).toEqual({ permalink: api.posts[0]!.permalink });
    await conn.deletePost(creds, r.platformPostId);
    expect(await conn.getStatus(creds, r.platformPostId)).toEqual({ state: 'not_found' });
    expect(await conn.readBack(creds, r.platformPostId)).toBeNull();
  });
});
