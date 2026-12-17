// Contract tests: the Instagram connector and sign-in against a doc-shaped fake. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { FakeInstagram, igError } from './fake-instagram';
import { GraphError } from './graph';
import { InstagramConnector } from './instagram';
import { instagramAuthorizeUrl, instagramSignIn, instagramTokensFor, isInstagramTokens } from './instagram-oauth';

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const REDIRECT = 'https://app.example.test/api/connect/instagram/callback';

function setup() {
  const api = new FakeInstagram(undefined, undefined, () => NOW);
  const slept: number[] = [];
  const conn = new InstagramConnector({
    sessions: async () => ({ userId: api.userId, accessToken: api.token }), fetch: api.fetch, now: () => NOW, sleep: async (ms) => { slept.push(ms); },
  });
  return { api, conn, slept, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg?token=t`, mime: 'image/jpeg', width: 1080, height: 1350, bytes: 400_000 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 9_000_000, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'feed_image', caption, overrides: {}, media: [photo(1)], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Instagram sign-in', () => {
  it('starts on Facebook Login for Business with the configuration, not a list of permissions', () => {
    const u = new URL(instagramAuthorizeUrl('123', REDIRECT, 'state-1', '456'));
    expect(u.origin + u.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(u.searchParams.get('client_id')).toBe('123');
    expect(u.searchParams.get('config_id')).toBe('456');
    expect(u.searchParams.get('scope')).toBeNull();
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(u.searchParams.get('state')).toBe('state-1');
  });

  it('trades the code for the portfolio token and lists the accounts the owner included', async () => {
    const { api } = setup();
    api.otherAccounts.push({ id: '17841400000000002', username: 'cornercookieco' });
    const s = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1#_', fetch: api.fetch, now: () => NOW });
    expect(s).toEqual({
      accessToken: api.token, clientBusinessId: '900000000000001', obtainedAt: NOW,
      accounts: [{ userId: api.userId, username: 'pinehillpottery' }, { userId: '17841400000000002', username: 'cornercookieco' }],
    });
    expect(api.calls[0]!.params).toMatchObject({ client_id: '1', redirect_uri: REDIRECT, code: 'code-1' });
    await expect(instagramSignIn({ appId: '1', appSecret: 'wrong', redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch })).rejects.toBeInstanceOf(GraphError);
  });

  it('keeps only the account this one is for, matched by username', async () => {
    const { api } = setup();
    api.otherAccounts.push({ id: '17841400000000002', username: 'cornercookieco' });
    const s = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW });
    const t = instagramTokensFor(s, '@CornerCookieCo');
    expect(t).toEqual({ via: 'unified', userId: '17841400000000002', username: 'cornercookieco', accessToken: api.token, obtainedAt: NOW, clientBusinessId: '900000000000001' });
    expect(isInstagramTokens(t)).toBe(true);
    expect(instagramTokensFor(s, 'someoneelse')).toBeNull();
  });

  it('reads every page at the same address, taking only the cursor, and stops once the account is found', async () => {
    const { api } = setup();
    api.accountsPageSize = 1;
    api.otherAccounts.push({ id: '17841400000000002', username: 'cornercookieco' }, { id: '17841400000000003', username: 'third' });
    const all = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW });
    expect(all.accounts.map((a) => a.username)).toEqual(['pinehillpottery', 'cornercookieco', 'third']);
    expect(all.incomplete).toBeUndefined();
    expect(api.calls.filter((c) => c.step === 'accounts').map((c) => c.params.after)).toEqual([undefined, 'cur-1', 'cur-2']);
    const before = api.calls.length;
    const early = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW, want: '@CornerCookieCo' });
    expect(early.accounts.map((a) => a.username)).toEqual(['pinehillpottery', 'cornercookieco']);
    expect(api.calls.slice(before).filter((c) => c.step === 'accounts')).toHaveLength(2);
  });

  it('says the list was cut short when there are more pages than it reads', async () => {
    const { api } = setup();
    api.accountsPageSize = 1;
    for (let i = 0; i < 25; i++) api.otherAccounts.push({ id: `${17841400000000100 + i}`, username: `acct${i}` });
    const s = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW, want: 'nobody' });
    expect(s.accounts).toHaveLength(20);
    expect(s.incomplete).toBe(true);
  });

  it('says the list was cut short when Meta offers another page but no cursor to reach it', async () => {
    const { api } = setup();
    api.fail('accounts', { status: 200, body: { data: [{ id: '17841400000000009', username: 'other' }], paging: { next: 'https://graph.facebook.com/next' } } });
    const s = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW, want: 'pinehillpottery' });
    expect(s.accounts.map((a) => a.username)).toEqual(['other']);
    expect(s.incomplete).toBe(true);
  });

  it('still signs in when Meta does not say which portfolio was picked', async () => {
    const { api } = setup();
    api.clientBusinessId = null;
    api.fail('me', { status: 400, body: igError(100, undefined, 'Tried accessing nonexisting field (client_business_id)') });
    const s = await instagramSignIn({ appId: '1', appSecret: api.appSecret, redirectUri: REDIRECT, code: 'code-1', fetch: api.fetch, now: () => NOW });
    expect(s.clientBusinessId).toBeUndefined();
    expect(instagramTokensFor(s, 'pinehillpottery')?.userId).toBe(api.userId);
  });

  it('refuses a record from the old Instagram Login', () => {
    expect(isInstagramTokens({ userId: '1', username: 'z', accessToken: 't', obtainedAt: NOW, expiresAt: NOW + 1 })).toBe(false);
  });
});

describe('Instagram publishing', () => {
  it('posts one photo with its words and description, and never sets a disclosure field', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Mail day\r\nis here', { overrides: { altText: ['Two envelopes'] } }));
    expect(r).toMatchObject({ ok: true, state: 'published', platformPostId: 'p2', permalink: 'https://www.instagram.com/p/p2/' });
    expect(api.calls[0]!.params).toEqual({ image_url: photo(1).url, caption: 'Mail day\nis here', alt_text: 'Two envelopes', access_token: api.token });
    expect(api.steps()).toEqual(['create', 'status', 'publish', 'read']);
  });

  it('posts a carousel: items first, words on the carousel only', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Three', { postType: 'carousel', media: [photo(1), photo(2), photo(3)] }));
    expect(r).toMatchObject({ ok: true, state: 'published' });
    const created = api.calls.filter((c) => c.step === 'create').map((c) => c.params);
    expect(created.slice(0, 3).every((p) => p.is_carousel_item === 'true' && !p.caption)).toBe(true);
    expect(created[3]).toMatchObject({ media_type: 'CAROUSEL', children: 'c1,c2,c3', caption: 'Three' });
  });

  it('a Reel that needs longer is handed back as processing, then published once, under its own id', async () => {
    const { api, conn, creds } = setup();
    api.containerStatuses = ['IN_PROGRESS'];
    const r = await conn.publish(creds, target('Reel', { postType: 'reel_short', media: [video] }));
    expect(r).toEqual({ ok: true, platformPostId: 'container:c1', state: 'processing' });
    expect(api.calls[0]!.params).toMatchObject({ media_type: 'REELS', video_url: video.url, caption: 'Reel' });
    expect(api.posts).toHaveLength(0);
    expect(await conn.getStatus(creds, 'container:c1')).toEqual({ state: 'processing' });
    api.containerStatuses = ['FINISHED'];
    expect(await conn.readBack(creds, 'container:c1')).toBeNull();
    expect(api.posts).toHaveLength(0); // a read never publishes
    expect(await conn.getStatus(creds, 'container:c1')).toEqual({ state: 'published', platformPostId: 'p2', permalink: 'https://www.instagram.com/p/p2/' });
    expect(await conn.getStatus(creds, 'container:c1')).toEqual({ state: 'published' });
    expect(api.posts).toHaveLength(1);
  });

  it('a trial reel asks Instagram to show it to non-followers first, with the graduation the owner picked', async () => {
    for (const [mode, strategy] of [['manual', 'MANUAL'], ['auto', 'SS_PERFORMANCE']] as const) {
      const { api, conn, creds } = setup();
      const r = await conn.publish(creds, target('Trial', { postType: 'reel_short', media: [video], overrides: { trialReel: mode } }));
      expect(r).toMatchObject({ ok: true, state: 'published' });
      expect(JSON.parse(String(api.calls[0]!.params.trial_params))).toEqual({ graduation_strategy: strategy });
    }
    // A normal reel, an unknown value, or a photo never carries trial_params.
    for (const extra of [{ postType: 'reel_short' as const, media: [video] }, { postType: 'reel_short' as const, media: [video], overrides: { trialReel: 'yes' } }, { overrides: { trialReel: 'manual' } }]) {
      const { api, conn, creds } = setup();
      await conn.publish(creds, target('Plain', extra));
      expect(api.calls[0]!.params.trial_params).toBeUndefined();
    }
  });

  it('a lost publish answer never makes a second post', async () => {
    for (const afterWrite of [true, false]) {
      const { api, conn, creds } = setup();
      expect(conn.canFindExisting).toBe(false);
      api.fail('publish', { status: 0, throw: true, afterWrite });
      const r = await conn.publish(creds, target('Once'));
      expect(r).toEqual({ ok: true, platformPostId: 'container:c1', state: 'processing' });
      expect(await conn.getStatus(creds, 'container:c1')).toMatchObject({ state: 'published' });
      expect(api.posts).toHaveLength(1);
      expect(await conn.readBack(creds, 'container:c1')).toEqual({}); // proof, without a link
    }
  });

  it('a container that fails or runs out is a failure with nothing posted', async () => {
    const { api, conn, creds } = setup();
    api.containerStatuses = ['ERROR'];
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'instagram.invalid_post', mayHavePublished: false } });
    api.containerStatuses = ['EXPIRED'];
    expect(await conn.getStatus(creds, 'container:c1')).toMatchObject({ state: 'failed', error: { class: 'retryable', mayHavePublished: false } });
  });

  it('refuses a post with nothing to show, a video with other media, and too many photos', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('words', { media: [] }))).toMatchObject({ ok: false, error: { code: 'instagram.needs_media' } });
    expect(await conn.publish(creds, target('x', { media: [video, photo(1)] }))).toMatchObject({ ok: false, error: { code: 'instagram.one_video' } });
    expect(await conn.publish(creds, target('x', { media: Array.from({ length: 11 }, (_, i) => photo(i)) }))).toMatchObject({ ok: false, error: { code: 'instagram.too_many_photos' } });
    expect(api.calls).toHaveLength(0);
  });

  it('reads Instagram’s own error codes', async () => {
    const cases: [ReturnType<typeof igError>, Record<string, unknown>][] = [
      [igError(4, 2207051, 'restricted activity'), { class: 'policy_hold', code: 'instagram.blocked' }],
      [igError(9, 2207042, 'limit'), { class: 'retryable', code: 'instagram.quota_exceeded', mayHavePublished: false }],
      [igError(25, 2207050, 'restricted'), { class: 'user_fixable', affectsAccount: true }],
      [igError(9007, 2207027, 'not ready'), { class: 'retryable', mayHavePublished: false }],
      [igError(36003, 2207009, 'aspect ratio'), { class: 'user_fixable', code: 'instagram.invalid_post' }],
      [igError(190, 463, 'expired'), { class: 'user_fixable', code: 'instagram.token_expired', affectsAccount: true }],
    ];
    for (const [body, want] of cases) {
      const { api, conn, creds } = setup();
      api.fail('publish', { status: 400, body });
      expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: want });
      expect(api.posts).toHaveLength(0);
    }
  });
});
