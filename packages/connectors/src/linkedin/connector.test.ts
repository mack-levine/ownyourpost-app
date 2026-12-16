// Contract tests: the LinkedIn connector and sign-in against a doc-shaped fake API. No network.
import { describe, expect, it } from 'vitest';
import { canDeleteOnPlatform } from '../delete';
import type { TargetInput } from '../types';
import { LinkedInConnector } from './connector';
import { LINKEDIN_SCOPES, LinkedInAuthError, linkedinAuthorizeUrl, linkedinSignIn } from './oauth';

const NOW = Date.UTC(2026, 11, 16, 15, 0);
const APP = { clientId: '78abcdefgh1234', clientSecret: 'secret-xyz' };
const REDIRECT = 'https://app.example.test/api/connect/linkedin/callback';
const ASSET = 'urn:li:digitalmediaAsset:C5422AQEbc381YmIuvg';
const UPLOAD = 'https://api.linkedin.com/mediaUpload/C5422AQEbc381YmIuvg/feedshare-uploadedImage/0?ca=vector_feedshare&cn=uploads';

interface Seen { method: string; url: string; body: unknown; headers: Headers }

function fakeLinkedIn(reply: Record<string, () => Response> = {}, polls = 2) {
  const seen: Seen[] = [];
  let assetPolls = 0;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const http = async (input: string, init: RequestInit = {}) => {
    const u = new URL(input);
    if (u.hostname === 'storage.example.test') return new Response(new Uint8Array(u.pathname.endsWith('.mp4') ? 3_000_000 : 1234));
    const body = typeof init.body === 'string' ? (init.body.startsWith('{') ? JSON.parse(init.body) : init.body) : init.body;
    seen.push({ method: init.method ?? 'GET', url: input, body, headers: new Headers(init.headers) });
    const custom = reply[u.pathname];
    if (custom) return custom();
    if (u.pathname === '/oauth/v2/accessToken') {
      const f = new URLSearchParams(String(init.body));
      if (f.get('code') === 'stale') return json({ error: 'invalid_request', error_description: 'Unable to retrieve access token: appid/redirect uri/code verifier does not match authorization code.' }, 400);
      return json({ access_token: 'AQV-access', expires_in: 5_184_000, scope: 'email,openid,profile,w_member_social', token_type: 'Bearer' });
    }
    if (u.pathname === '/v2/userinfo') return json({ sub: '782bbtaQ', name: 'Pat Potter', given_name: 'Pat', family_name: 'Potter', locale: { country: 'US', language: 'en' } });
    if (u.pathname === '/v2/assets' && u.searchParams.get('action') === 'registerUpload') {
      return json({ value: { uploadMechanism: { 'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': { headers: {}, uploadUrl: UPLOAD } }, mediaArtifact: 'urn:li:digitalmediaMediaArtifact:(…)', asset: ASSET } });
    }
    if (u.pathname.startsWith('/mediaUpload/')) return new Response(null, { status: 201 });
    if (u.pathname.startsWith('/v2/assets/')) {
      assetPolls++;
      return json({ recipes: [{ recipe: 'urn:li:digitalmediaRecipe:feedshare-image', status: assetPolls < polls ? 'WAITING_UPLOAD' : 'AVAILABLE' }] });
    }
    if (u.pathname === '/v2/ugcPosts') return json({ id: 'urn:li:share:6844785523593134080' }, 201, { 'x-restli-id': 'urn:li:share:6844785523593134080' });
    if (u.pathname.startsWith('/v2/ugcPosts/') && init.method === 'DELETE') return new Response(null, { status: 204 });
    return json({ message: 'Not found', status: 404 }, 404);
  };
  return { http, seen, json };
}

function setup(reply: Record<string, () => Response> = {}, polls = 2) {
  const li = fakeLinkedIn(reply, polls);
  let t = NOW;
  const conn = new LinkedInConnector({
    sessions: async () => ({ personId: '782bbtaQ', accessToken: 'AQV-access' }),
    fetch: li.http, now: () => t, sleep: async (ms) => { t += ms; }, mediaWaitMs: 30_000,
  });
  return { ...li, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number, mime = 'image/jpeg') => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg`, mime, width: 1080, height: 1080, bytes: 1234 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4', mime: 'video/mp4', width: 1280, height: 720, bytes: 3_000_000, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});
const posts = (seen: Seen[]) => seen.filter((s) => new URL(s.url).pathname === '/v2/ugcPosts');

describe('LinkedIn sign-in', () => {
  it('sends the owner to LinkedIn with openid, profile and w_member_social', () => {
    const u = new URL(linkedinAuthorizeUrl(APP.clientId, REDIRECT, 'state-1'));
    expect(u.origin + u.pathname).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code', client_id: APP.clientId, redirect_uri: REDIRECT, state: 'state-1', scope: 'openid profile w_member_social',
    });
    expect(LINKEDIN_SCOPES).toContain('w_member_social');
  });

  it('trades the code for a 60-day token and reads who signed in', async () => {
    const li = fakeLinkedIn();
    const t = await linkedinSignIn({ app: APP, redirectUri: REDIRECT, code: 'code-1', fetch: li.http, now: () => NOW });
    expect(t).toEqual({ personId: '782bbtaQ', name: 'Pat Potter', accessToken: 'AQV-access', expiresAt: NOW + 5_184_000_000, scope: 'email,openid,profile,w_member_social' });
    const tokenCall = li.seen[0]!;
    expect(Object.fromEntries(new URLSearchParams(String(tokenCall.body)))).toEqual({
      grant_type: 'authorization_code', code: 'code-1', redirect_uri: REDIRECT, client_id: APP.clientId, client_secret: APP.clientSecret,
    });
    expect(li.seen[1]!.headers.get('authorization')).toBe('Bearer AQV-access');
  });

  it("refuses when LinkedIn did not grant posting, or says nothing of who it is", async () => {
    const noPost = fakeLinkedIn({ '/oauth/v2/accessToken': () => new Response(JSON.stringify({ access_token: 'x', expires_in: 100, scope: 'openid,profile' }), { status: 200 }) });
    await expect(linkedinSignIn({ app: APP, redirectUri: REDIRECT, code: 'c', fetch: noPost.http })).rejects.toMatchObject({ code: 'scope_missing' });
    const noMe = fakeLinkedIn({ '/v2/userinfo': () => new Response(JSON.stringify({ message: 'Not enough permissions' }), { status: 403 }) });
    await expect(linkedinSignIn({ app: APP, redirectUri: REDIRECT, code: 'c', fetch: noMe.http })).rejects.toMatchObject({ code: 'profile' });
    await expect(linkedinSignIn({ app: APP, redirectUri: REDIRECT, code: 'stale', fetch: fakeLinkedIn().http })).rejects.toBeInstanceOf(LinkedInAuthError);
  });
});

describe('LinkedIn posting', () => {
  it('posts words as the member, publicly', async () => {
    const s = setup();
    const r = await s.conn.publish(s.creds, target('Kiln day.\r\nCome by (and bring a friend) #pottery'));
    expect(r).toEqual({ ok: true, platformPostId: 'urn:li:share:6844785523593134080', permalink: 'https://www.linkedin.com/feed/update/urn:li:share:6844785523593134080/', state: 'published' });
    const [p] = posts(s.seen);
    expect(p!.headers.get('x-restli-protocol-version')).toBe('2.0.0');
    expect(p!.body).toEqual({
      author: 'urn:li:person:782bbtaQ',
      lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': { shareCommentary: { text: 'Kiln day.\nCome by (and bring a friend) #pottery' }, shareMediaCategory: 'NONE' } },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    });
  });

  it('registers a photo, sends it, waits until it is ready, then posts it', async () => {
    const s = setup();
    const r = await s.conn.publish(s.creds, target('New mugs', { postType: 'feed_image', media: [photo(1)] }));
    expect(r.ok).toBe(true);
    const reg = s.seen.find((x) => x.url.includes('registerUpload'))!;
    expect(reg.body).toEqual({ registerUploadRequest: {
      recipes: ['urn:li:digitalmediaRecipe:feedshare-image'], owner: 'urn:li:person:782bbtaQ',
      serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
    } });
    const put = s.seen.find((x) => x.url === UPLOAD)!;
    expect(put.method).toBe('PUT');
    expect(put.headers.get('authorization')).toBe('Bearer AQV-access');
    expect(s.seen.filter((x) => x.url.includes('/v2/assets/C5422AQEbc381YmIuvg')).length).toBe(2);
    expect((posts(s.seen)[0]!.body as { specificContent: Record<string, unknown> }).specificContent['com.linkedin.ugc.ShareContent'])
      .toEqual({ shareCommentary: { text: 'New mugs' }, shareMediaCategory: 'IMAGE', media: [{ status: 'READY', media: ASSET }] });
  });

  it('posts one MP4 video as a video', async () => {
    const s = setup();
    const r = await s.conn.publish(s.creds, target('Throwing a bowl', { postType: 'video', media: [video] }));
    expect(r.ok).toBe(true);
    expect((s.seen.find((x) => x.url.includes('registerUpload'))!.body as { registerUploadRequest: { recipes: string[] } }).registerUploadRequest.recipes)
      .toEqual(['urn:li:digitalmediaRecipe:feedshare-video']);
    expect(JSON.stringify(posts(s.seen)[0]!.body)).toContain('"shareMediaCategory":"VIDEO"');
  });

  it('refuses before sending anything: two items, a WebP photo, a MOV video, nothing at all, or over 3,000 characters', async () => {
    const s = setup();
    for (const t of [
      target('x', { media: [photo(1), photo(2)] }),
      target('x', { media: [photo(1, 'image/webp')] }),
      target('x', { media: [{ ...video, mime: 'video/quicktime' }] }),
      target('   '),
      target('a'.repeat(3001)),
    ]) {
      const r = await s.conn.publish(s.creds, t);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.mayHavePublished).toBe(false);
    }
    expect(s.seen).toEqual([]);
  });

  it('gives up on a file LinkedIn never makes ready, before posting', async () => {
    const s = setup({}, 1000);
    const r = await s.conn.publish(s.creds, target('x', { media: [photo(1)] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ class: 'retryable', mayHavePublished: false });
    expect(posts(s.seen)).toEqual([]);
  });

  it('will not send the token to an upload address that is not LinkedIn', async () => {
    const s = setup({ '/v2/assets': () => new Response(JSON.stringify({ value: { asset: ASSET, uploadMechanism: { 'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': { uploadUrl: 'https://evil.example/x' } } } }), { status: 200 }) });
    const r = await s.conn.publish(s.creds, target('x', { media: [photo(1)] }));
    expect(r.ok).toBe(false);
    expect(s.seen.some((x) => x.url.startsWith('https://evil.example'))).toBe(false);
  });

  it('says what went wrong: 401 means connect again, 422 means the post itself, a lost answer may have posted', async () => {
    const expired = setup({ '/v2/ugcPosts': () => new Response(JSON.stringify({ message: 'Invalid access token', serviceErrorCode: 65600, status: 401 }), { status: 401 }) });
    const a = await expired.conn.publish(expired.creds, target('hi'));
    expect(!a.ok && a.error).toMatchObject({ code: 'linkedin.token_expired', affectsAccount: true, mayHavePublished: false });

    const dup = setup({ '/v2/ugcPosts': () => new Response(JSON.stringify({ message: 'Content is a duplicate of urn:li:share:1', status: 422 }), { status: 422 }) });
    const b = await dup.conn.publish(dup.creds, target('hi'));
    expect(!b.ok && b.error).toMatchObject({ code: 'linkedin.invalid_post', class: 'user_fixable' });

    const lost = setup({ '/v2/ugcPosts': () => { throw new TypeError('socket hang up'); } });
    const c = await lost.conn.publish(lost.creds, target('hi'));
    expect(!c.ok && c.error).toMatchObject({ code: 'linkedin.response_lost', mayHavePublished: true });
    expect(lost.conn.canFindExisting).toBe(false);

    const forbidden = setup({ '/v2/ugcPosts': () => new Response(JSON.stringify({ message: 'Not enough permissions to access: ugcPosts.CREATE', status: 403 }), { status: 403 }) });
    const d = await forbidden.conn.publish(forbidden.creds, target('hi'));
    expect(!d.ok && d.error).toMatchObject({ code: 'linkedin.forbidden', affectsAccount: true });
  });

  it('deletes a post by its URL-encoded id, and a post already gone counts as deleted', async () => {
    const s = setup();
    await s.conn.deletePost(s.creds, 'urn:li:share:6844785523593134080');
    const del = s.seen.find((x) => x.method === 'DELETE')!;
    expect(del.url).toBe('https://api.linkedin.com/v2/ugcPosts/urn%3Ali%3Ashare%3A6844785523593134080');
    const gone = setup({ '/v2/ugcPosts/urn%3Ali%3Ashare%3A1': () => new Response('{}', { status: 404 }) });
    await expect(gone.conn.deletePost(gone.creds, 'urn:li:share:1')).resolves.toBeUndefined();
    expect(gone.seen.at(-1)!.url).toContain('urn%3Ali%3Ashare%3A1');
    await expect(s.conn.deletePost(s.creds, '../../v2/me')).rejects.toThrow();
    expect(canDeleteOnPlatform('linkedin', 'urn:li:ugcPost:7')).toBe(true);
    expect(canDeleteOnPlatform('linkedin', 'abc')).toBe(false);
  });
});
