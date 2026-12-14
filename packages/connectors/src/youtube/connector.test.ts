import { describe, expect, it } from 'vitest';
import { captionHash } from '../hash';
import type { TargetInput } from '../types';
import { classifyYouTube, YouTubeConnector, youtubeTitle, YOUTUBE_UPLOAD } from './connector';
import { refreshYouTubeToken, youtubeAuthorizeUrl, youtubeSignIn, YouTubeAuthError, YOUTUBE_SCOPES, type YouTubeTokens } from './oauth';

interface Call { url: string; init: RequestInit & { duplex?: string } }
type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = async (url: string, init: RequestInit = {}) => { calls.push({ url, init }); return handler(url, init); };
  return { fn, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=abc';
const target = (over: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a1', postType: 'video', scheduledAt: new Date().toISOString(),
  caption: 'How Pine Hill glazes a mug\nA Tuesday at the kiln.',
  overrides: { consentGiven: true, privacyStatus: 'unlisted', madeForKids: false },
  disclosure: {},
  media: [{ assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/kiln.mp4', mime: 'video/mp4', width: 1920, height: 1080, bytes: 11 }],
  ...over,
});
const creds = { accountId: 'a1', accessToken: async () => 'unused' };
const storage = async () => new Response('video-bytes', { status: 200 });

function connector(handler: Handler) {
  const f = fakeFetch(handler);
  const c = new YouTubeConnector({ sessions: async () => ({ accessToken: 'tok' }), fetch: f.fn, mediaFetch: storage });
  return { c, calls: f.calls };
}

describe('YouTube publish', () => {
  it('opens a resumable session with the person’s choices, then sends the video', async () => {
    const { c, calls } = connector((url, init) => {
      if (url.startsWith(YOUTUBE_UPLOAD) && init.method === 'POST') return new Response(null, { status: 200, headers: { location: SESSION } });
      if (url === SESSION) return json(201, { id: 'vid123', status: { uploadStatus: 'uploaded' } });
      return json(404, {});
    });
    const r = await c.publish(creds, target({ disclosure: { containsSyntheticMedia: true } }));
    expect(r).toEqual({ ok: true, platformPostId: 'vid123', permalink: 'https://www.youtube.com/watch?v=vid123', state: 'processing' });
    expect(calls[0]!.url).toBe(`${YOUTUBE_UPLOAD}?uploadType=resumable&part=snippet,status`);
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-upload-content-length': '11', 'x-upload-content-type': 'video/mp4' });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      snippet: { title: 'How Pine Hill glazes a mug', description: 'How Pine Hill glazes a mug\nA Tuesday at the kiln.' },
      status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false, containsSyntheticMedia: true },
    });
    expect(calls[1]!.init).toMatchObject({ method: 'PUT', duplex: 'half', headers: { authorization: 'Bearer tok', 'content-length': '11', 'content-type': 'video/mp4' } });
  });

  it('never labels a video synthetic unless the owner said so', async () => {
    const { c, calls } = connector((url) => url === SESSION ? json(201, { id: 'v' }) : new Response(null, { status: 200, headers: { location: SESSION } }));
    await c.publish(creds, target());
    expect(JSON.parse(String(calls[0]!.init.body)).status.containsSyntheticMedia).toBe(false);
  });

  it('sends nothing without consent or the two choices', async () => {
    const { c, calls } = connector(() => json(500, {}));
    for (const overrides of [{ privacyStatus: 'public', madeForKids: false }, { consentGiven: true, madeForKids: false }, { consentGiven: true, privacyStatus: 'public' }, { consentGiven: true, privacyStatus: 'everyone', madeForKids: true }]) {
      const r = await c.publish(creds, target({ overrides }));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ class: 'user_fixable', mayHavePublished: false });
    }
    expect(calls).toHaveLength(0);
  });

  it('refuses photos and the characters YouTube forbids', async () => {
    const { c } = connector(() => json(500, {}));
    const photo = await c.publish(creds, target({ media: [{ ...target().media[0]!, mime: 'image/jpeg' }] }));
    expect(photo.ok || photo.error.code).toBe('youtube.one_video');
    const angle = await c.publish(creds, target({ caption: 'Mugs <3' }));
    expect(angle.ok || angle.error.code).toBe('youtube.angle_brackets');
  });

  it('asks the session when the answer is lost, and finds a finished upload', async () => {
    let put = 0;
    const { c, calls } = connector((url, init) => {
      if (init.method === 'POST') return new Response(null, { status: 200, headers: { location: SESSION } });
      put++;
      if (put === 1) throw new TypeError('socket hang up');
      return json(200, { id: 'vid9', status: { uploadStatus: 'processed' } });
    });
    const r = await c.publish(creds, target());
    expect(r).toMatchObject({ ok: true, platformPostId: 'vid9', state: 'published' });
    expect(calls[2]!.init.headers).toMatchObject({ authorization: 'Bearer tok', 'content-range': 'bytes */11', 'content-length': '0' });
  });

  it('an unfinished upload means nothing was posted; an unknown one may have been', async () => {
    let answer = 308;
    const { c } = connector((url, init) => {
      if (init.method === 'POST') return new Response(null, { status: 200, headers: { location: SESSION } });
      if ((init.headers as Record<string, string>)['content-range']) return new Response(null, { status: answer });
      return json(503, {});
    });
    const incomplete = await c.publish(creds, target());
    expect(incomplete.ok || incomplete.error).toMatchObject({ class: 'retryable', mayHavePublished: false });
    answer = 400;
    const unknown = await c.publish(creds, target());
    expect(unknown.ok || unknown.error).toMatchObject({ class: 'retryable', mayHavePublished: true });
  });

  it('a refused session start sent nothing', async () => {
    const { c } = connector(() => json(403, { error: { code: 403, message: 'quota', errors: [{ reason: 'quotaExceeded' }] } }));
    const r = await c.publish(creds, target());
    expect(r.ok || r.error).toMatchObject({ class: 'retryable', code: 'youtube.quota_exceeded', mayHavePublished: false });
  });
});

describe('YouTube status and lookups', () => {
  it('maps upload and processing states', async () => {
    let item: unknown = { id: 'v', status: { uploadStatus: 'uploaded' }, processingDetails: { processingStatus: 'processing' } };
    const { c, calls } = connector(() => json(200, { items: item ? [item] : [] }));
    expect((await c.getStatus(creds, 'v')).state).toBe('processing');
    expect(calls[0]!.url).toContain('/videos?part=status,processingDetails&id=v');
    item = { id: 'v', status: { uploadStatus: 'processed' } };
    expect(await c.getStatus(creds, 'v')).toEqual({ state: 'published', permalink: 'https://www.youtube.com/watch?v=v' });
    item = { id: 'v', status: { uploadStatus: 'rejected', rejectionReason: 'duplicate' } };
    expect(await c.getStatus(creds, 'v')).toMatchObject({ state: 'failed', error: { code: 'youtube.rejected_duplicate' } });
    item = null;
    expect((await c.getStatus(creds, 'v')).state).toBe('not_found');
  });

  it('reads views, likes and comments, 50 videos a call; a refusal keeps YouTube’s answer', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `v${i}`);
    const { c, calls } = connector((url) => json(200, { items: url.includes('id=v0,') ? [
      { id: 'v0', statistics: { viewCount: '1250', likeCount: '40', commentCount: '3', favoriteCount: '0' } },
      { id: 'v1', statistics: { viewCount: '7' } }, // likes hidden, comments off
    ] : [] }));
    const got = await c.fetchPostMetrics(creds, ids);
    expect(got).toEqual({
      v0: [{ metric: 'views', value: 1250, sourceField: 'viewCount' }, { metric: 'likes', value: 40, sourceField: 'likeCount' }, { metric: 'comments', value: 3, sourceField: 'commentCount' }],
      v1: [{ metric: 'views', value: 7, sourceField: 'viewCount' }, { metric: 'likes', value: null, sourceField: 'likeCount' }, { metric: 'comments', value: null, sourceField: 'commentCount' }],
    });
    expect(calls.map((x) => x.url.split('id=')[1]!.split(',').length)).toEqual([50, 1]);
    const quota = connector(() => json(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }));
    const thrown = await quota.c.fetchPostMetrics(creds, ['v0']).catch((e: unknown) => e);
    expect(quota.c.classifyError({ thrown })).toEqual(classifyYouTube(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }));
    const signedOut = new YouTubeConnector({ sessions: async () => { throw new YouTubeAuthError('invalid_grant', 'Google signed Own Your Post out.'); } });
    const dead = await signedOut.fetchPostMetrics(creds, ['v0']).catch((e: unknown) => e);
    expect(signedOut.classifyError({ thrown: dead })).toMatchObject({ code: classifyYouTube(401, null).code, ownerMessage: 'Google signed Own Your Post out.' });
  });

  it('finds an upload by its description on the channel’s uploads list', async () => {
    const caption = 'How Pine Hill glazes a mug\nA Tuesday at the kiln.';
    const { c } = connector((url) => url.includes('/channels')
      ? json(200, { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] })
      : json(200, { items: [
        { snippet: { description: 'Something else', publishedAt: '2026-12-14T10:00:00Z', resourceId: { videoId: 'other' } } },
        { snippet: { description: caption, publishedAt: '2026-12-14T10:01:00Z', resourceId: { videoId: 'mine' } } },
      ] }));
    const q = { captionHash: captionHash(caption), windowStart: '2026-12-14T09:55:00Z', windowEnd: '2026-12-14T10:30:00Z' };
    expect(await c.findExisting(creds, q)).toEqual({ platformPostId: 'mine', permalink: 'https://www.youtube.com/watch?v=mine' });
    expect(await c.findExisting(creds, { ...q, windowEnd: '2026-12-14T10:00:30Z' })).toBeNull();
  });

  it('reads further pages until the uploads are older than the window', async () => {
    const caption = 'Kiln day';
    const { c, calls } = connector((url) => url.includes('/channels')
      ? json(200, { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] })
      : url.includes('pageToken=p2')
        ? json(200, { items: [{ snippet: { description: caption, publishedAt: '2026-12-14T10:00:00Z', resourceId: { videoId: 'deep' } } }] })
        : json(200, { nextPageToken: 'p2', items: [{ snippet: { description: 'Other', publishedAt: '2026-12-14T10:05:00Z', resourceId: { videoId: 'o' } } }] }));
    const q = { captionHash: captionHash(caption), windowStart: '2026-12-14T09:55:00Z', windowEnd: '2026-12-14T10:30:00Z' };
    expect(await c.findExisting(creds, q)).toMatchObject({ platformPostId: 'deep' });
    expect(calls).toHaveLength(3);
  });

  it('classifies Google errors', () => {
    expect(classifyYouTube(401, null)).toMatchObject({ class: 'user_fixable', affectsAccount: true });
    expect(classifyYouTube(400, { error: { errors: [{ reason: 'uploadLimitExceeded' }] } })).toMatchObject({ class: 'retryable', code: 'youtube.channel.quota_exceeded' });
    expect(classifyYouTube(503, null)).toMatchObject({ class: 'retryable' });
    expect(classifyYouTube(400, { error: { message: 'bad title', errors: [{ reason: 'invalidTitle' }] } })).toMatchObject({ class: 'user_fixable', code: 'youtube.invalidTitle' });
  });

  it('takes the title from the first line with words, cut to 100', () => {
    expect(youtubeTitle('\n\n  Kiln day  \nmore')).toBe('Kiln day');
    expect(Array.from(youtubeTitle('🏺'.repeat(150)))).toHaveLength(100);
  });
});

describe('Google sign-in', () => {
  it('asks for offline access with upload and read-only scopes', () => {
    const u = new URL(youtubeAuthorizeUrl('cid', 'https://app.example.test/api/connect/youtube/callback', 's'));
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: 'cid', response_type: 'code', access_type: 'offline', prompt: 'consent', state: 's', scope: YOUTUBE_SCOPES.join(' '),
    });
  });

  it('exchanges the code, checks the scopes and reads the channel', async () => {
    const f = fakeFetch((url) => url.includes('oauth2')
      ? json(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3599, scope: YOUTUBE_SCOPES.join(' ') })
      : json(200, { items: [{ id: 'UC1', snippet: { title: 'Pine Hill Pottery', customUrl: '@PineHillPottery' } }] }));
    const t = await youtubeSignIn({ clientId: 'c', clientSecret: 's', redirectUri: 'https://x.test/cb', code: 'k', fetch: f.fn, now: () => 1000 });
    expect(t).toMatchObject({ channelId: 'UC1', handle: 'pinehillpottery', accessToken: 'at', refreshToken: 'rt', expiresAt: 1000 + 3599_000 });
    expect(String(f.calls[0]!.init.body)).toContain('grant_type=authorization_code');

    const partial = fakeFetch(() => json(200, { access_token: 'at', refresh_token: 'rt', scope: YOUTUBE_SCOPES[0] }));
    await expect(youtubeSignIn({ clientId: 'c', clientSecret: 's', redirectUri: 'r', code: 'k', fetch: partial.fn })).rejects.toThrow(/Both YouTube permissions/);
  });

  it('refreshes and keeps the refresh token', async () => {
    const t: YouTubeTokens = { channelId: 'UC1', handle: 'h', title: 't', accessToken: 'old', refreshToken: 'rt', expiresAt: 0, scope: '' };
    const f = fakeFetch(() => json(200, { access_token: 'new', expires_in: 3600 }));
    expect(await refreshYouTubeToken(t, { clientId: 'c', clientSecret: 's', fetch: f.fn, now: () => 5 })).toMatchObject({ accessToken: 'new', refreshToken: 'rt', expiresAt: 3_600_005 });
    const dead = fakeFetch(() => json(400, { error: 'invalid_grant' }));
    await expect(refreshYouTubeToken(t, { clientId: 'c', clientSecret: 's', fetch: dead.fn })).rejects.toMatchObject({ code: 'invalid_grant' });
  });
});
