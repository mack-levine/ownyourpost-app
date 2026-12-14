// Contract tests: the Facebook Page connector and sign-in against a doc-shaped fake. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { FacebookPageConnector } from './facebook';
import { facebookAuthorizeUrl, facebookSignIn, pageForHandle, type FacebookPage } from './facebook-oauth';
import { FakeFacebook } from './fake-facebook';
import { GraphError } from './graph';

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const REDIRECT = 'https://app.example.test/api/connect/facebook/callback';

function setup() {
  const api = new FakeFacebook(undefined, () => NOW);
  const conn = new FacebookPageConnector({ sessions: async () => ({ pageId: api.pageId, accessToken: api.pageToken }), fetch: api.fetch, now: () => NOW });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg?token=t`, mime: 'image/jpeg', width: 1080, height: 1350, bytes: 400_000 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 9_000_000, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Facebook sign-in', () => {
  it('asks for what posting to a Page and reading its post numbers need', () => {
    const u = new URL(facebookAuthorizeUrl('123', REDIRECT, 'state-1'));
    expect(u.origin + u.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(u.searchParams.get('scope')).toBe('pages_show_list,pages_read_engagement,pages_manage_posts,read_insights');
    expect(u.searchParams.get('state')).toBe('state-1');
  });

  it('reads the Pages with a long-lived token', async () => {
    const { api } = setup();
    const r = await facebookSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch });
    expect(r).toEqual({ userId: '9001', pages: [{ id: api.pageId, name: "Pine Hill Pottery", username: 'pinehillpottery', accessToken: 'page-token-1', mayPost: true }] });
    await expect(facebookSignIn({ appId: '1', appSecret: 'wrong', redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch })).rejects.toBeInstanceOf(GraphError);
  });

  it('picks the Page by its username or number, never by its name', () => {
    const p = (id: string, name: string, username?: string): FacebookPage => ({ id, name, accessToken: 't', mayPost: true, ...(username ? { username } : {}) });
    expect(pageForHandle([p('9', 'pinehillpottery'), p('2', 'Renamed', 'PineHillPottery')], '@pinehillpottery')?.id).toBe('2');
    expect(pageForHandle([p('9', 'pinehillpottery')], 'pinehillpottery')).toBeNull();
    expect(pageForHandle([p('42', 'Other')], '42')?.id).toBe('42');
  });
});

describe('Facebook publishing', () => {
  it('posts words', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Mail day'));
    expect(r).toMatchObject({ ok: true, state: 'published', platformPostId: `${api.pageId}_101`, permalink: `https://www.facebook.com/${api.pageId}_101` });
    expect(api.calls[0]).toMatchObject({ step: 'feed', params: { message: 'Mail day' } });
  });

  it('posts one photo with its words and description', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('One', { postType: 'feed_image', media: [photo(1)], overrides: { altText: ['Envelope'] } }))).toMatchObject({ ok: true, state: 'published' });
    expect(api.calls[0]).toMatchObject({ step: 'photo', params: { url: photo(1).url, caption: 'One', alt_text_custom: 'Envelope' } });
  });

  it('posts several photos on one post: nothing is public until the last call', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Two', { postType: 'carousel', media: [photo(1), photo(2)] }))).toMatchObject({ ok: true });
    expect(api.steps().slice(0, 3)).toEqual(['photo', 'photo', 'feed']);
    expect(api.calls.slice(0, 2).every((c) => c.params.published === 'false')).toBe(true);
    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]!.photos).toHaveLength(2);
  });

  it('posts a Reel: Facebook fetches it, then puts it up when ready', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Reel', { postType: 'reel_short', media: [video] }));
    expect(r).toEqual({ ok: true, platformPostId: '101', state: 'processing' });
    expect(api.steps()).toEqual(['reel_start', 'upload', 'reel_finish']);
    expect(api.calls[1]!.headers).toMatchObject({ authorization: 'OAuth page-token-1', file_url: video.url });
    expect(api.calls[2]!.params).not.toHaveProperty('is_ai_generated');
    expect(await conn.getStatus(creds, '101')).toEqual({ state: 'processing' });
    api.reels.get('101')!.status = { video_status: 'ready', publishing_phase: { status: 'complete', publish_status: 'published' } };
    expect(await conn.getStatus(creds, '101')).toEqual({ state: 'published', permalink: 'https://www.facebook.com/reel/101/' });
    expect(await conn.readBack(creds, '101')).toEqual({ permalink: 'https://www.facebook.com/reel/101/' });
  });

  it('a Reel Facebook cannot use fails with its reason; one that never arrives posts nothing', async () => {
    const { api, conn, creds } = setup();
    await conn.publish(creds, target('Reel', { postType: 'reel_short', media: [video] }));
    api.reels.get('101')!.status = { video_status: 'error', processing_phase: { status: 'error', error: { message: 'Aspect ratio is wrong' } } };
    expect(await conn.getStatus(creds, '101')).toMatchObject({ state: 'failed', error: { class: 'user_fixable', ownerMessage: expect.stringContaining('Aspect ratio is wrong') } });
    api.fail('upload', { status: 500, body: {} });
    expect(await conn.publish(creds, target('R2', { postType: 'reel_short', media: [video] }))).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
  });

  it('a lost answer may have posted, and is left to a person: Facebook is never searched', async () => {
    const { api, conn, creds } = setup();
    expect(conn.canFindExisting).toBe(false);
    api.fail('reel_finish', { status: 0, throw: true, afterWrite: true });
    expect(await conn.publish(creds, target('Reel', { postType: 'reel_short', media: [video] }))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    api.fail('feed', { status: 0, throw: true, afterWrite: true }, { status: 200, body: {} });
    expect(await conn.publish(creds, target('Words'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    expect(await conn.publish(creds, target('No id'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
  });

  it('a lost permission asks for reconnecting', async () => {
    const { api, conn, creds } = setup();
    api.fail('feed', { status: 400, body: { error: { code: 200, message: 'no permission', type: 'OAuthException' } } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'facebook_page.permission_missing', affectsAccount: true } });
  });
});

describe('Facebook delete', () => {
  it('deletes a Page post with DELETE /{post-id}; an ambiguous "does not exist" answer is thrown, not taken as deleted', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Kiln day'));
    if (!r.ok) throw new Error('publish failed');
    await conn.deletePost(creds, r.platformPostId);
    expect(api.posts).toEqual([]);
    expect(api.calls.at(-1)).toMatchObject({ step: 'delete', params: { access_token: api.pageToken } });
    // Graph answers 100/33 for a gone post and for a missing permission alike.
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toBeInstanceOf(GraphError);
  });

  it('leaves a Reel to the owner, and throws when Facebook refuses', async () => {
    const { api, conn, creds } = setup();
    await expect(conn.deletePost(creds, '123')).rejects.toThrow(/Reel/);
    const r = await conn.publish(creds, target('Kiln day'));
    if (!r.ok) throw new Error('publish failed');
    api.fail('delete', { status: 403, body: { error: { message: 'Permissions error', type: 'OAuthException', code: 200 } } });
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toBeInstanceOf(GraphError);
  });
});
