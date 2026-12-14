// Contract tests: the Mastodon connector and sign-in against a doc-shaped fake server. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { ApiError, NotSent } from '../webapi';
import { mastodonOrigin, parseMastodonHandle } from './api';
import { MastodonConnector } from './connector';
import { FakeMastodon } from './fake-mastodon';
import { MASTODON_SCOPES, mastodonAuthorizeUrl, mastodonSignIn, registerMastodonApp } from './oauth';

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const REDIRECT = 'https://app.example.test/api/connect/mastodon/callback';
const KEY = 'a'.repeat(64);

function setup() {
  const api = new FakeMastodon();
  let t = NOW;
  const conn = new MastodonConnector({
    sessions: async () => ({ instance: api.origin, accessToken: api.token }), fetch: api.fetch,
    now: () => t, sleep: async (ms) => { t += ms; }, mediaWaitMs: 10_000, pollMs: 1_000,
  });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg?token=t`, mime: 'image/jpeg', width: 1080, height: 1350, bytes: 1234 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 1234, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Mastodon handles and servers', () => {
  it('reads the server from the handle and refuses anything that is not a public host name', () => {
    expect(parseMastodonHandle('@PineHill@Mastodon.Social')).toEqual({ username: 'pinehill', host: 'mastodon.social', origin: 'https://mastodon.social' });
    for (const bad of ['pinehill', 'pinehill@localhost', 'pinehill@127.0.0.1', 'pinehill@x.social/evil', 'pinehill@x.social:8443', 'pinehill@a@b.social', 'zi.ps@x.social']) {
      expect(parseMastodonHandle(bad)).toBeNull();
    }
    expect(mastodonOrigin('169.254.169.254')).toBeNull();
  });
});

describe('Mastodon sign-in', () => {
  it('registers on the server, sends the owner to approve, and reads whose account it is', async () => {
    const { api } = setup();
    const app = await registerMastodonApp({ origin: api.origin, redirectUri: REDIRECT, website: 'https://app.example.test', fetch: api.fetch });
    expect(app).toEqual({ clientId: 'client-1', clientSecret: 'secret-1' });
    expect(api.apps[0]).toMatchObject({ redirect_uris: REDIRECT, scopes: MASTODON_SCOPES });

    const u = new URL(mastodonAuthorizeUrl(api.origin, app.clientId, REDIRECT, 'state-1'));
    expect(u.origin + u.pathname).toBe(`${api.origin}/oauth/authorize`);
    expect(Object.fromEntries(u.searchParams)).toEqual({ response_type: 'code', client_id: 'client-1', redirect_uri: REDIRECT, scope: MASTODON_SCOPES, state: 'state-1' });

    const t = await mastodonSignIn({ origin: api.origin, app, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW });
    expect(t).toEqual({ instance: api.origin, accountId: '109000000000000001', username: 'pinehillpottery', accessToken: api.token, obtainedAt: NOW });
    await expect(mastodonSignIn({ origin: api.origin, app, redirectUri: REDIRECT, code: 'stale', fetch: api.fetch })).rejects.toBeInstanceOf(ApiError);
  });
});

describe('Mastodon publishing', () => {
  it("posts words with the account's own visibility and the engine key as Idempotency-Key", async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Mail day\r\nis here'), KEY)).toEqual({
      ok: true, state: 'published', platformPostId: '101', permalink: `${api.origin}/@pinehillpottery/101`,
    });
    expect(api.calls[0]).toMatchObject({ step: 'status', headers: { 'idempotency-key': KEY, authorization: `Bearer ${api.token}` }, fields: { status: 'Mail day\nis here' } });
    expect(api.calls[0]!.fields).not.toHaveProperty('visibility');
  });

  it('a resend with the same key gives back the same post', async () => {
    const { api, conn, creds } = setup();
    await conn.publish(creds, target('Once'), KEY);
    expect(await conn.publish(creds, target('Once'), KEY)).toMatchObject({ ok: true, platformPostId: '101' });
    expect(api.statuses).toHaveLength(1);
  });

  it('uploads photos with their descriptions, then makes one post', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Two', { postType: 'feed_image', media: [photo(1), photo(2)], overrides: { altText: ['Envelope', ''] } }), KEY);
    expect(r).toMatchObject({ ok: true, state: 'published' });
    expect(api.steps()).toEqual(['read_media', 'media', 'read_media', 'media', 'status']);
    expect([...api.media.values()].map((m) => m.description)).toEqual(['Envelope', undefined]);
    expect(api.statuses[0]!.mediaIds).toEqual(['101', '102']);
  });

  it('waits for a video to be prepared before posting it', async () => {
    const { api, conn, creds } = setup();
    api.videoPolls = 2;
    expect(await conn.publish(creds, target('Video', { postType: 'video', media: [video] }), KEY)).toMatchObject({ ok: true });
    expect(api.steps()).toEqual(['read_media', 'media', 'media_get', 'media_get', 'media_get', 'status']);
  });

  it('a video that is never ready posts nothing, and the run tries again later', async () => {
    const { api, conn, creds } = setup();
    api.videoPolls = 100;
    expect(await conn.publish(creds, target('Video', { postType: 'video', media: [video] }), KEY)).toMatchObject({
      ok: false, error: { class: 'retryable', mayHavePublished: false },
    });
    expect(api.statuses).toHaveLength(0);
  });

  it('refuses a video with photos, and more than 4 photos, before sending anything', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('x', { media: [video, photo(1)] }), KEY)).toMatchObject({ ok: false, error: { code: 'mastodon.one_video' } });
    expect(await conn.publish(creds, target('x', { media: [1, 2, 3, 4, 5].map(photo) }), KEY)).toMatchObject({ ok: false, error: { code: 'mastodon.too_many_photos' } });
    expect(api.calls).toHaveLength(0);
  });

  it('a lost answer may have posted, and is left to a person: Mastodon is never searched', async () => {
    const { api, conn, creds } = setup();
    expect(conn.canFindExisting).toBe(false);
    api.fail('status', { status: 0, throw: true, afterWrite: true }, { status: 502, body: {} }, { status: 200, body: {} });
    for (let i = 0; i < 3; i++) expect(await conn.publish(creds, target(`Words ${i}`), KEY)).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    await expect(conn.findExisting()).rejects.toThrow();
  });

  it('a posting call that never left this machine does not count as maybe posted', async () => {
    const { api, creds } = setup();
    const conn = new MastodonConnector({
      sessions: async () => ({ instance: api.origin, accessToken: api.token }),
      fetch: async () => { throw new NotSent('That server is not on the public internet.'); },
    });
    expect(await conn.publish(creds, target('Words'), KEY)).toMatchObject({ ok: false, error: { class: 'retryable', code: 'mastodon.network', mayHavePublished: false } });
  });

  it('a failure before the post is made never counts as maybe posted', async () => {
    const { api, conn, creds } = setup();
    api.fail('media', { status: 0, throw: true }, { status: 503, body: {} });
    api.fail('read_media', { status: 403, body: {} });
    for (let i = 0; i < 3; i++) {
      expect(await conn.publish(creds, target('P', { postType: 'feed_image', media: [photo(1)] }), KEY)).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    }
    expect(api.statuses).toHaveLength(0);
  });

  it('a token the server no longer accepts asks for reconnecting; a 429 waits; a refusal says why', async () => {
    const { api, conn, creds } = setup();
    api.fail('status', { status: 401, body: { error: 'The access token is invalid' } });
    expect(await conn.publish(creds, target('x'), KEY)).toMatchObject({ ok: false, error: { code: 'mastodon.token_expired', affectsAccount: true } });
    api.fail('status', { status: 429, body: { error: 'Too many requests' } });
    expect(await conn.publish(creds, target('x'), KEY)).toMatchObject({ ok: false, error: { code: 'mastodon.rate_limited', class: 'retryable' } });
    expect(await conn.publish(creds, target('y'.repeat(501)), KEY)).toMatchObject({ ok: false, error: { code: 'mastodon.invalid_post', ownerMessage: expect.stringContaining('500') } });
  });

  it('reads a post back, and says when it is gone', async () => {
    const { conn, creds, api } = setup();
    await conn.publish(creds, target('Hi'), KEY);
    expect(await conn.readBack(creds, '101')).toEqual({ permalink: `${api.origin}/@pinehillpottery/101` });
    expect(await conn.getStatus(creds, '999')).toEqual({ state: 'not_found' });
    // An empty answer is not proof.
    api.fail('status_get', { status: 200, body: {} });
    expect(await conn.readBack(creds, '101')).toBeNull();
  });

  it('deletes a post; one already gone counts as deleted; other refusals are thrown', async () => {
    const { conn, creds, api } = setup();
    await conn.publish(creds, target('Hi'), KEY);
    await conn.deletePost(creds, '101');
    expect(api.statuses).toEqual([]);
    await conn.deletePost(creds, '101');
    api.fail('status_delete', { status: 403, body: { error: 'This action is not allowed' } });
    await expect(conn.deletePost(creds, '101')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads a post’s favourites, replies and boosts; a post that is gone gives none', async () => {
    const { conn, creds, api } = setup();
    await conn.publish(creds, target('Hi'), KEY);
    expect(await conn.fetchPostMetrics(creds, ['101', '999'])).toEqual({
      '101': [
        { metric: 'likes', value: 0, sourceField: 'favourites_count' },
        { metric: 'comments', value: 0, sourceField: 'replies_count' },
        { metric: 'shares', value: 0, sourceField: 'reblogs_count' },
      ],
    });
    api.fail('status_get', { status: 429, body: { error: 'Too many requests' } });
    await expect(conn.fetchPostMetrics(creds, ['101'])).rejects.toBeInstanceOf(ApiError);
  });

  it('never shows a token the server echoes back', async () => {
    const { api, conn, creds } = setup();
    api.fail('status', { status: 422, body: { error: `Validation failed for ${api.token}-${'x'.repeat(30)}` } });
    const r = await conn.publish(creds, target('x'), KEY);
    expect(JSON.stringify(r)).not.toContain('x'.repeat(30));
  });

  it('checks words against Mastodon limits', () => {
    const { conn } = setup();
    expect(conn.validate(target('x'.repeat(501))).map((r) => r.code)).toContain('caption.too_long');
    expect(conn.validate(target('fine'))).toEqual([]);
  });
});
