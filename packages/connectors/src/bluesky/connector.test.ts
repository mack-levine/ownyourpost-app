// Contract tests: the Bluesky connector against a lexicon-shaped fake PDS. No network.
import { describe, expect, it } from 'vitest';
import { deleteOrder } from '../delete';
import { captionHash, idempotencyKey } from '../hash';
import type { Rendition, TargetInput } from '../types';
import { BlueskyConnector, parsePostUri, POST_COLLECTION } from './connector';
import { detectFacets } from './facets';
import { FAKE_PDS, FakePds, fakeMediaUrl } from './fake-pds';
import { appPasswordSession, loginWithAppPassword, type AppPasswordTokens } from './session';
import { encodeTid, TID_RE, tidForAttempt } from './tid';

const NOW = Date.UTC(2026, 10, 2, 14, 0);

async function setup() {
  const pds = new FakePds();
  const tokens = await loginWithAppPassword('pinehillpottery.bsky.social', 'app-pass-test', { service: FAKE_PDS, fetch: pds.fetch });
  const saved: AppPasswordTokens[] = [];
  const session = appPasswordSession(tokens, { fetch: pds.fetch, onRefresh: async (t) => { saved.push(t); } });
  const conn = new BlueskyConnector({ sessions: async () => session, fetch: pds.fetch, now: () => NOW });
  const creds = { accountId: 'acct-1', accessToken: async () => 'unused' };
  return { pds, conn, creds, saved, tokens };
}

const image = (i: number, size = 1000): Rendition => ({
  assetId: `a${i}`, specKey: 'bluesky.image', url: fakeMediaUrl(`img${i}.jpg`, size), mime: 'image/jpeg', width: 1080, height: 1350, bytes: size,
});

const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'acct-1', postType: 'text', caption, overrides: {}, media: [], disclosure: {},
  scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Bluesky session', () => {
  it('logs in with an app password, keeps the tokens and the PDS from the DID document, and never keeps the password', async () => {
    const { tokens } = await setup();
    expect(tokens).toEqual({ did: 'did:plc:pinehillpottery', handle: 'pinehillpottery.bsky.social', pdsUrl: FAKE_PDS, accessJwt: 'access-1', refreshJwt: 'refresh-1' });
    expect(JSON.stringify(tokens)).not.toContain('app-pass-test');
  });

  it('a wrong app password is refused', async () => {
    const pds = new FakePds();
    await expect(loginWithAppPassword('x', 'nope', { service: FAKE_PDS, fetch: pds.fetch })).rejects.toThrow(/Invalid identifier/);
  });

  it('refreshes once on an expired access token, saves the new tokens and retries the call', async () => {
    const { pds, conn, creds, saved } = await setup();
    pds.expireAccessToken = true;
    const r = await conn.publish(creds, target('Mail day!'), idempotencyKey('t1', 0));
    expect(r.ok).toBe(true);
    expect(saved).toEqual([expect.objectContaining({ accessJwt: 'access-r1', refreshJwt: 'refresh-r1' })]);
    expect(pds.calls.map((c) => c.nsid)).toContain('com.atproto.server.refreshSession');
  });

  it('a refresh token that no longer works means reconnect, for the whole account', async () => {
    const { pds, conn, creds } = await setup();
    pds.expireAccessToken = true;
    pds.refreshFails = true;
    const r = await conn.publish(creds, target('Mail day!'), idempotencyKey('t1', 0));
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'bluesky.token_expired', affectsAccount: true } });
  });
});

describe('Bluesky publish', () => {
  it('writes an app.bsky.feed.post with facets at UTF-8 byte offsets, no labels, and a permalink', async () => {
    const { pds, conn, creds } = await setup();
    const caption = 'Café 🎉 letters from @friend.bsky.social at https://pinehillpottery.com #penpals';
    const r = await conn.publish(creds, target(caption), idempotencyKey('t1', 0));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const { rkey } = parsePostUri(r.platformPostId)!;
    expect(r.permalink).toBe(`https://bsky.app/profile/did:plc:pinehillpottery/post/${rkey}`);
    const rec = pds.records.get(rkey)!.value as { $type: string; text: string; createdAt: string; facets: { index: { byteStart: number; byteEnd: number }; features: { $type: string }[] }[]; labels?: unknown };
    expect(rec).toMatchObject({ $type: POST_COLLECTION, text: caption, createdAt: new Date(NOW).toISOString() });
    expect(rec.labels).toBeUndefined();
    const bytes = new TextEncoder().encode(caption);
    const spans = rec.facets.map((f) => [f.features[0]!.$type.split('#')[1], new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd))]);
    expect(spans).toEqual([['mention', '@friend.bsky.social'], ['link', 'https://pinehillpottery.com'], ['tag', '#penpals']]);
  });

  it('posts a caption typed in a browser (CRLF line breaks) with plain line breaks, the link still in place, and finds it again', async () => {
    const { pds, conn, creds } = await setup();
    const typed = 'Tomorrow is MAIL day! \r\n\r\nSending Pine Hill as gift? Sign up as a gift: https://pinehillpottery.com/join?';
    const r = await conn.publish(creds, target(typed), idempotencyKey('t1', 0));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rec = pds.records.get(parsePostUri(r.platformPostId)!.rkey)!.value as { text: string; facets: { index: { byteStart: number; byteEnd: number }; features: { uri?: string }[] }[] };
    expect(rec.text).toBe('Tomorrow is MAIL day! \n\nSending Pine Hill as gift? Sign up as a gift: https://pinehillpottery.com/join?');
    const bytes = new TextEncoder().encode(rec.text);
    expect(rec.facets.map((f) => [new TextDecoder().decode(bytes.slice(f.index.byteStart, f.index.byteEnd)), f.features[0]!.uri]))
      .toEqual([['https://pinehillpottery.com/join', 'https://pinehillpottery.com/join']]);
    const found = await conn.findExisting(creds, {
      captionHash: captionHash(typed), windowStart: new Date(NOW - 60_000).toISOString(), windowEnd: new Date(NOW + 60_000).toISOString(),
    });
    expect(found?.platformPostId).toBe(r.platformPostId);
  });

  it('uploads each image and embeds it with its alt text and aspect ratio', async () => {
    const { pds, conn, creds } = await setup();
    const r = await conn.publish(creds, target('Two new kits', { postType: 'feed_image', media: [image(1), image(2)], overrides: { altText: ['A red mailbox', 'Stickers'] } }), idempotencyKey('t1', 0));
    expect(r.ok).toBe(true);
    expect(pds.blobs).toEqual([{ mime: 'image/jpeg', size: 1000 }, { mime: 'image/jpeg', size: 1000 }]);
    const embed = ([...pds.records.values()][0]!.value as { embed: { $type: string; images: { alt: string; aspectRatio: unknown; image: { ref: { $link: string } } }[] } }).embed;
    expect(embed.$type).toBe('app.bsky.embed.images');
    expect(embed.images.map((i) => i.alt)).toEqual(['A red mailbox', 'Stickers']);
    expect(embed.images[0]!.aspectRatio).toEqual({ width: 1080, height: 1350 });
    expect(embed.images[1]!.image.ref.$link).toBe('bafkreiblob2');
  });

  it('missing alt text is sent as an empty string, which the lexicon requires to be present', async () => {
    const { pds, conn, creds } = await setup();
    await conn.publish(creds, target('One photo', { postType: 'feed_image', media: [image(1)] }), idempotencyKey('t1', 0));
    expect(([...pds.records.values()][0]!.value as { embed: { images: { alt: string }[] } }).embed.images[0]!.alt).toBe('');
  });

  it('the same attempt sent twice makes one post: the record key comes from the idempotency key', async () => {
    const { pds, conn, creds } = await setup();
    const key = idempotencyKey('t1', 0);
    const a = await conn.publish(creds, target('Mail day!'), key);
    const b = await conn.publish(creds, target('Mail day!'), key);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(b.platformPostId).toBe(a.platformPostId);
    expect(pds.records.size).toBe(1);
    const c = await conn.publish(creds, target('Mail day!'), idempotencyKey('t1', 1));   // a new generation is a new post
    expect(c.ok).toBe(true);
    expect(pds.records.size).toBe(2);
  });

  it('reads back, reports not found, and finds an existing post by caption hash inside the window only', async () => {
    const { conn, creds } = await setup();
    const r = await conn.publish(creds, target('Find me'), idempotencyKey('t1', 0));
    if (!r.ok) throw new Error('publish failed');
    expect(await conn.readBack(creds, r.platformPostId)).toEqual({ permalink: r.permalink });
    expect(await conn.getStatus(creds, 'at://did:plc:pinehillpottery/app.bsky.feed.post/3zzzzzzzzzzzz')).toEqual({ state: 'not_found' });
    const win = (from: number, to: number) => ({ captionHash: captionHash('Find me'), windowStart: new Date(from).toISOString(), windowEnd: new Date(to).toISOString() });
    expect(await conn.findExisting(creds, win(NOW - 60_000, NOW + 60_000))).toEqual({ platformPostId: r.platformPostId, permalink: r.permalink });
    expect(await conn.findExisting(creds, win(NOW + 60_000, NOW + 120_000))).toBeNull();
    expect(await conn.findExisting(creds, { ...win(NOW - 60_000, NOW + 60_000), captionHash: captionHash('Other') })).toBeNull();
  });

  it('pages through more than 100 records when looking for a post', async () => {
    const { conn, creds } = await setup();
    const first = await conn.publish(creds, target('The old one'), idempotencyKey('old', 0));
    for (let i = 0; i < 120; i++) await conn.publish(creds, target(`Filler ${i}`, { scheduledAt: new Date(NOW + 60_000 * (i + 1)).toISOString() }), idempotencyKey(`f${i}`, 0));
    const found = await conn.findExisting(creds, { captionHash: captionHash('The old one'), windowStart: new Date(NOW - 1000).toISOString(), windowEnd: new Date(NOW + 1000).toISOString() });
    expect(first.ok && found?.platformPostId === first.platformPostId).toBe(true);
  });

  it('public counts become likes, comments, shares and saves; views are not reported', async () => {
    const { conn, creds } = await setup();
    const r = await conn.publish(creds, target('Counts'), idempotencyKey('t1', 0));
    if (!r.ok) throw new Error('publish failed');
    const m = await conn.fetchPostMetrics(creds, [r.platformPostId]);
    expect(m[r.platformPostId]).toEqual([
      { metric: 'likes', value: 3, sourceField: 'likeCount' },
      { metric: 'comments', value: 2, sourceField: 'replyCount' },
      { metric: 'shares', value: 2, sourceField: 'repostCount+quoteCount' },
      { metric: 'saves', value: 4, sourceField: 'bookmarkCount' },
    ]);
    expect(await conn.fetchAccountMetrics(creds)).toEqual({ 'acct-1': [{ metric: 'followers', value: 42, sourceField: 'followersCount' }] });
  });

  it('deletes a post by its record key', async () => {
    const { pds, conn, creds } = await setup();
    const r = await conn.publish(creds, target('Bye'), idempotencyKey('t1', 0));
    if (!r.ok) throw new Error('publish failed');
    await conn.deletePost(creds, r.platformPostId);
    expect(pds.records.size).toBe(0);
  });

  it('deletes a thread last part first, then the first part; a part already gone counts as deleted', async () => {
    const { pds, conn, creds } = await setup();
    const one = await conn.publish(creds, target('Part one'), idempotencyKey('t1', 0));
    if (!one.ok) throw new Error('publish failed');
    const two = await conn.publish(creds, target('Part two', { overrides: { replyTo: { id: one.platformPostId, rootId: one.platformPostId } } }), idempotencyKey('t1', 1));
    if (!two.ok) throw new Error('publish failed');
    const three = await conn.publish(creds, target('Part three', { overrides: { replyTo: { id: two.platformPostId, rootId: one.platformPostId } } }), idempotencyKey('t1', 2));
    if (!three.ok) throw new Error('publish failed');
    const ids = deleteOrder(one.platformPostId, [{ id: one.platformPostId }, { id: two.platformPostId }, { id: three.platformPostId }]);
    expect(ids).toEqual([three.platformPostId, two.platformPostId, one.platformPostId]);
    await conn.deletePost(creds, ids[0]!); // gone before the owner pressed Delete
    for (const id of ids) await conn.deletePost(creds, id);
    expect(pds.records.size).toBe(0);
    expect(pds.deleted.slice(1)).toEqual(ids.map((id) => parsePostUri(id)!.rkey));
  });
});

describe('Bluesky errors', () => {
  const cases: [string, Parameters<FakePds['fail']>[1], Record<string, unknown>][] = [
    ['429 with Retry-After', { status: 429, body: { error: 'RateLimitExceeded', message: 'Rate Limit Exceeded' }, headers: { 'retry-after': '90' } },
      { class: 'retryable', code: 'bluesky.rate_limited', retryAfterMs: 90_000, mayHavePublished: false }],
    ['429 with only RateLimit-Reset', { status: 429, body: { error: 'RateLimitExceeded' }, headers: { 'ratelimit-reset': String(NOW / 1000 + 300) } },
      { class: 'retryable', retryAfterMs: 300_000 }],
    ['401 InvalidToken (not refreshable)', { status: 401, body: { error: 'InvalidToken', message: 'Token could not be verified' } },
      { class: 'user_fixable', code: 'bluesky.token_expired', affectsAccount: true }],
    ['account taken down', { status: 400, body: { error: 'AccountTakedown', message: 'Account has been taken down' } },
      { class: 'user_fixable', code: 'bluesky.account_restricted', affectsAccount: true }],
    ['invalid record', { status: 400, body: { error: 'InvalidRequest', message: 'Record/text must not be longer than 300 graphemes' } },
      { class: 'user_fixable', code: 'bluesky.invalid_post' }],
    ['blob too large', { status: 400, body: { error: 'BlobTooLarge', message: 'This file is too large' } },
      { class: 'system_fixable', code: 'bluesky.media_out_of_spec' }],
    ['500 on create', { status: 500, body: { error: 'InternalServerError' } },
      { class: 'retryable', code: 'bluesky.server_error_maybe_posted', mayHavePublished: true }],
    ['connection dropped on create', { status: 0, throw: true },
      { class: 'retryable', code: 'bluesky.response_lost', mayHavePublished: true }],
  ];

  it.each(cases)('%s on createRecord', async (_name, outcome, expected) => {
    const { pds, conn, creds } = await setup();
    pds.fail('com.atproto.repo.createRecord', outcome);
    const r = await conn.publish(creds, target('Mail day!'), idempotencyKey('t1', 0));
    expect(r).toMatchObject({ ok: false, error: expected });
  });

  it('a 401 is refreshed once; a second 401 after refreshing means reconnect', async () => {
    const { pds, conn, creds } = await setup();
    const unauthorized = { status: 401, body: { error: 'AuthenticationRequired', message: 'Invalid token' } };
    pds.fail('com.atproto.repo.createRecord', unauthorized, unauthorized);
    const r = await conn.publish(creds, target('Mail day!'), idempotencyKey('t1', 0));
    expect(r).toMatchObject({ ok: false, error: { code: 'bluesky.token_expired', affectsAccount: true } });
    expect(pds.calls.filter((c) => c.nsid === 'com.atproto.server.refreshSession')).toHaveLength(1);
  });

  it('failures before the post is written never say it may be up', async () => {
    const { pds, conn, creds } = await setup();
    pds.fail('com.atproto.repo.uploadBlob', { status: 0, throw: true });
    const a = await conn.publish(creds, target('Photo', { postType: 'feed_image', media: [image(1)] }), idempotencyKey('t1', 0));
    expect(a).toMatchObject({ ok: false, error: { class: 'retryable', code: 'bluesky.network', mayHavePublished: false } });
    pds.fail('com.atproto.repo.uploadBlob', { status: 503, body: { error: 'ServiceUnavailable' } });
    const b = await conn.publish(creds, target('Photo', { postType: 'feed_image', media: [image(1)] }), idempotencyKey('t1', 0));
    expect(b).toMatchObject({ ok: false, error: { code: 'bluesky.server_error', mayHavePublished: false } });
    expect(pds.records.size).toBe(0);
  });

  it('a lost response on create, then a retry of the same attempt, still makes one post', async () => {
    const { pds, conn, creds } = await setup();
    pds.fail('com.atproto.repo.createRecord', { status: 504, body: { error: 'GatewayTimeout' }, afterWrite: true });
    const key = idempotencyKey('t1', 0);
    const a = await conn.publish(creds, target('Mail day!'), key);
    expect(a).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    const b = await conn.publish(creds, target('Mail day!'), key);
    expect(b.ok).toBe(true);
    expect(pds.records.size).toBe(1);
  });

  it('classifyError works from a raw status and body', async () => {
    const { conn } = await setup();
    expect(conn.classifyError({ status: 429, body: { error: 'RateLimitExceeded' } }).class).toBe('retryable');
    expect(conn.classifyError({ thrown: new TypeError('fetch failed') }).mayHavePublished).toBe(true);
  });
});

describe('record keys', () => {
  it('are valid TIDs, the same for the same attempt and different across attempts', () => {
    const a = tidForAttempt(idempotencyKey('t1', 0), NOW);
    expect(a).toMatch(TID_RE);
    expect(tidForAttempt(idempotencyKey('t1', 0), NOW)).toBe(a);
    expect(tidForAttempt(idempotencyKey('t1', 1), NOW)).not.toBe(a);
    expect(encodeTid(0n, 0)).toBe('2222222222222');
  });

  it('sort by time like client-made TIDs', () => {
    expect(tidForAttempt('k', NOW) < tidForAttempt('k', NOW + 2000)).toBe(true);
  });
});

describe('facets', () => {
  const none = async () => null;
  it('skips a mention whose handle does not resolve and keeps trailing punctuation out of links and tags', async () => {
    const text = 'Hi @nobody.example.com, see https://example.com/a. #mail!';
    const f = await detectFacets(text, none);
    const bytes = new TextEncoder().encode(text);
    expect(f.map((x) => new TextDecoder().decode(bytes.slice(x.index.byteStart, x.index.byteEnd)))).toEqual(['https://example.com/a', '#mail']);
  });

  it('does not make a tag out of a URL fragment, or out of a number', async () => {
    const f = await detectFacets('Read https://example.com/#top and #2026', none);
    expect(f.map((x) => x.features[0]!.$type)).toEqual(['app.bsky.richtext.facet#link']);
  });

  it('turns a bare domain into a full https link', async () => {
    const f = await detectFacets('Visit pinehillpottery.com today', none);
    expect(f[0]!.features[0]).toEqual({ $type: 'app.bsky.richtext.facet#link', uri: 'https://pinehillpottery.com' });
  });
});
