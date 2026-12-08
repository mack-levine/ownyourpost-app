import { describe, expect, it } from 'vitest';
import { postUri, readBlueskyNumbers } from './bluesky-numbers';

const DID = 'did:plc:abc123';
const fakeApi = (posts: Record<string, object>, calls: string[] = []) => async (input: string) => {
  const url = new URL(input);
  calls.push(url.pathname.split('/').pop() + url.search);
  if (url.pathname.endsWith('com.atproto.identity.resolveHandle')) {
    return url.searchParams.get('handle') === 'zip.bsky.social'
      ? new Response(JSON.stringify({ did: DID }), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ error: 'InvalidRequest', message: 'Unable to resolve handle' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  const uris = url.searchParams.getAll('uris');
  return new Response(JSON.stringify({ posts: uris.flatMap((u) => (posts[u] ? [{ uri: u, ...posts[u] }] : [])) }), { status: 200, headers: { 'content-type': 'application/json' } });
};

describe('postUri', () => {
  const resolve = async (h: string) => (h === 'zip.bsky.social' ? DID : null);

  it('uses the stored id, or works it out from a pasted link', async () => {
    expect(await postUri({ id: 't', platformPostId: `at://${DID}/app.bsky.feed.post/3k1`, permalink: null }, resolve)).toBe(`at://${DID}/app.bsky.feed.post/3k1`);
    expect(await postUri({ id: 't', platformPostId: null, permalink: 'https://bsky.app/profile/Zip.bsky.social/post/3k2' }, resolve)).toBe(`at://${DID}/app.bsky.feed.post/3k2`);
    expect(await postUri({ id: 't', platformPostId: null, permalink: `https://bsky.app/profile/${DID}/post/3k3?ref=x` }, resolve)).toBe(`at://${DID}/app.bsky.feed.post/3k3`);
  });

  it('gives nothing for a link that is not a Bluesky post, or a handle nobody has', async () => {
    expect(await postUri({ id: 't', platformPostId: null, permalink: 'https://x.com/zip/status/1' }, resolve)).toBeNull();
    expect(await postUri({ id: 't', platformPostId: null, permalink: 'https://bsky.app/profile/nobody.example/post/3k2' }, resolve)).toBeNull();
    expect(await postUri({ id: 't', platformPostId: null, permalink: null }, resolve)).toBeNull();
    expect(await postUri({ id: 't', platformPostId: 'https://evil.example/app.bsky.feed.post/1', permalink: null }, resolve)).toBeNull();
  });
});

describe('readBlueskyNumbers', () => {
  it('reads the public counts with their fields, adds reposts and quotes, and looks a handle up once', async () => {
    const calls: string[] = [];
    const http = fakeApi({
      [`at://${DID}/app.bsky.feed.post/3k1`]: { likeCount: 12, replyCount: 1, repostCount: 3, quoteCount: 2, bookmarkCount: 4 },
      [`at://${DID}/app.bsky.feed.post/3k2`]: { likeCount: 0, replyCount: 0, repostCount: 2 },
    }, calls);
    const out = await readBlueskyNumbers([
      { id: 'a', platformPostId: `at://${DID}/app.bsky.feed.post/3k1`, permalink: null },
      { id: 'b', platformPostId: null, permalink: 'https://bsky.app/profile/zip.bsky.social/post/3k2' },
      { id: 'c', platformPostId: null, permalink: 'https://bsky.app/profile/zip.bsky.social/post/gone' },
      { id: 'd', platformPostId: null, permalink: 'https://example.com/not-a-post' },
    ], http);
    expect(out.get('a')).toEqual([
      { metric: 'likes', value: 12, field: 'likeCount' }, { metric: 'comments', value: 1, field: 'replyCount' },
      { metric: 'shares', value: 5, field: 'repostCount+quoteCount' }, { metric: 'saves', value: 4, field: 'bookmarkCount' },
    ]);
    // No quote count came back, so shares are not saved: reposts alone would undercount them.
    expect(out.get('b')).toEqual([{ metric: 'likes', value: 0, field: 'likeCount' }, { metric: 'comments', value: 0, field: 'replyCount' }]);
    expect(out.has('c')).toBe(false); // deleted on Bluesky: left out, never zero
    expect(out.has('d')).toBe(false);
    expect(calls.filter((c) => c.startsWith('com.atproto.identity.resolveHandle'))).toHaveLength(1);
  });

  it('asks for nothing when no target is a Bluesky post', async () => {
    const calls: string[] = [];
    expect((await readBlueskyNumbers([{ id: 'x', platformPostId: null, permalink: null }], fakeApi({}, calls))).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
