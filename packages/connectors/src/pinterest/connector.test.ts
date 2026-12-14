// Contract tests: the Pinterest connector and sign-in against a fake shaped like the v5 OpenAPI spec (5.32.0). No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { listPinterestBoards } from './api';
import { PinterestConnector } from './connector';
import { PINTEREST_SCOPES, PinterestAuthError, pinterestAuthorizeUrl, pinterestNeedsRenewal, pinterestSignIn, refreshPinterestToken } from './oauth';

const NOW = Date.UTC(2026, 11, 14, 15, 0);
const DAY = 86_400_000;
const APP = { appId: '1234567', appSecret: 'test-secret-not-real' };
const REDIRECT = 'https://app.example.test/api/connect/pinterest/callback';

interface Call { method: string; url: string; headers: Record<string, string>; body: unknown }

/** Answers like Pinterest's API, and keeps every request. `script` overrides one path's answer. */
function fakePinterest(script: Record<string, (c: Call) => Response> = {}) {
  const calls: Call[] = [];
  let polls = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const http = async (input: string, init: RequestInit = {}) => {
    const u = new URL(input);
    const body = typeof init.body === 'string' ? (init.body.startsWith('{') ? JSON.parse(init.body) : init.body) : init.body;
    const c: Call = { method: init.method ?? 'GET', url: input, headers: (init.headers ?? {}) as Record<string, string>, body };
    calls.push(c);
    const key = `${c.method} ${u.origin}${u.pathname}`;
    if (script[key]) return script[key](c);
    switch (key) {
      case 'GET https://storage.example.test/v.mp4': return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      case 'POST https://api.pinterest.com/v5/oauth/token': return json(200, { access_token: 'pina_access', refresh_token: 'pinr_refresh', expires_in: 2_592_000, refresh_token_expires_in: 5_184_000, scope: PINTEREST_SCOPES.join(',') });
      case 'GET https://api.pinterest.com/v5/user_account': return json(200, { username: 'pinehillpottery', account_type: 'BUSINESS' });
      case 'GET https://api.pinterest.com/v5/boards':
        return u.searchParams.get('bookmark')
          ? json(200, { items: [{ id: '222', name: 'Mugs' }], bookmark: null })
          : json(200, { items: [{ id: '111', name: 'Glazes' }, { id: 'x', name: 'bad id' }], bookmark: 'b2' });
      case 'POST https://api.pinterest.com/v5/media': return json(201, { media_id: '777', media_type: 'video', upload_url: 'https://upload.example.test/', upload_parameters: { key: 'uploads/1', policy: 'p' } });
      case 'POST https://upload.example.test/': return new Response(null, { status: 204 });
      case 'GET https://api.pinterest.com/v5/media/777': return json(200, { media_id: '777', status: ++polls < 2 ? 'processing' : 'succeeded' });
      case 'POST https://api.pinterest.com/v5/pins': return json(201, { id: '9001' });
      case 'GET https://api.pinterest.com/v5/pins/9001': return json(200, { id: '9001' });
      default: return json(404, { code: 3, message: 'not found' });
    }
  };
  return { http, calls, json };
}

function setup(script: Record<string, (c: Call) => Response> = {}) {
  const api = fakePinterest(script);
  let t = NOW;
  const conn = new PinterestConnector({
    sessions: async () => ({ accessToken: 'pina_access' }), fetch: api.http, now: () => t, sleep: async (ms) => { t += ms; }, mediaWaitMs: 30_000, pollMs: 1_000,
  });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}

const photo = { assetId: 'p1', specKey: 'original', url: 'https://storage.example.test/1.jpg?token=t', mime: 'image/jpeg', width: 1000, height: 1500, bytes: 1234 };
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 1234, durationMs: 20_000 };
const chosen = { boardId: '111', consentGiven: true, title: 'Spring glazes', link: 'https://pinehill.example.test/glazes', altText: ['Three blue mugs'] };
const target = (extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'pin', caption: 'New glazes\r\nout Friday', overrides: chosen, media: [photo], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Pinterest sign-in', () => {
  it('sends the owner to approve with the scopes Pin creation needs', () => {
    const u = new URL(pinterestAuthorizeUrl(APP.appId, REDIRECT, 'state-1'));
    expect(u.origin + u.pathname).toBe('https://www.pinterest.com/oauth/');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: '1234567', redirect_uri: REDIRECT, response_type: 'code', scope: 'boards:read,boards:write,pins:read,pins:write,user_accounts:read', state: 'state-1',
    });
  });

  it('trades the code with Basic auth and reads which account approved', async () => {
    const { api } = setup();
    const got = await pinterestSignIn({ ...APP, redirectUri: REDIRECT, code: 'code-1', fetch: api.http, now: () => NOW });
    expect(got).toEqual({
      business: true,
      tokens: { username: 'pinehillpottery', accessToken: 'pina_access', refreshToken: 'pinr_refresh', expiresAt: NOW + 30 * DAY, refreshExpiresAt: NOW + 60 * DAY, scope: PINTEREST_SCOPES.join(',') },
    });
    const tok = api.calls[0]!;
    expect(tok.headers.authorization).toBe(`Basic ${Buffer.from('1234567:test-secret-not-real').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(tok.body as string))).toEqual({ grant_type: 'authorization_code', code: 'code-1', redirect_uri: REDIRECT });
    expect(api.calls[1]!.headers.authorization).toBe('Bearer pina_access');
  });

  it('a refused code and a personal account are told apart', async () => {
    const refused = fakePinterest({ 'POST https://api.pinterest.com/v5/oauth/token': () => new Response(JSON.stringify({ code: 1, message: 'Invalid code' }), { status: 400 }) });
    await expect(pinterestSignIn({ ...APP, redirectUri: REDIRECT, code: 'x', fetch: refused.http })).rejects.toBeInstanceOf(PinterestAuthError);
    const personal = fakePinterest({ 'GET https://api.pinterest.com/v5/user_account': () => new Response(JSON.stringify({ username: 'pinehill', account_type: 'PINNER' })) });
    expect((await pinterestSignIn({ ...APP, redirectUri: REDIRECT, code: 'x', fetch: personal.http })).business).toBe(false);
  });

  it('renews with the refresh token once the access token is 5 days old, keeping the username', async () => {
    const { api } = setup();
    const old = { username: 'pinehillpottery', accessToken: 'old', refreshToken: 'pinr_old', expiresAt: NOW + 26 * DAY, refreshExpiresAt: NOW + 56 * DAY, scope: '' };
    expect(pinterestNeedsRenewal(old, NOW)).toBe(false);
    expect(pinterestNeedsRenewal({ ...old, expiresAt: NOW + 24 * DAY }, NOW)).toBe(true);
    const fresh = await refreshPinterestToken(old, { ...APP, fetch: api.http, now: () => NOW });
    expect(fresh).toMatchObject({ username: 'pinehillpottery', accessToken: 'pina_access', refreshToken: 'pinr_refresh', refreshExpiresAt: NOW + 60 * DAY });
    expect(Object.fromEntries(new URLSearchParams(api.calls[0]!.body as string))).toEqual({ grant_type: 'refresh_token', refresh_token: 'pinr_old' });
  });
});

describe('Pinterest boards', () => {
  it('reads every page and keeps only the id and name', async () => {
    const { api } = setup();
    expect(await listPinterestBoards(api.http, 'pina_access')).toEqual([{ id: '111', name: 'Glazes' }, { id: '222', name: 'Mugs' }]);
    expect(new URL(api.calls[1]!.url).searchParams.get('bookmark')).toBe('b2');
  });
});

describe('Pinterest publishing', () => {
  it('posts a photo Pin on the chosen board with title, description, link and alt text', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target())).toEqual({ ok: true, state: 'published', platformPostId: '9001', permalink: 'https://www.pinterest.com/pin/9001/' });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]!.body).toEqual({
      board_id: '111', media_source: { source_type: 'image_url', url: photo.url },
      title: 'Spring glazes', description: 'New glazes\nout Friday', link: 'https://pinehill.example.test/glazes', alt_text: 'Three blue mugs',
    });
  });

  it('never adds a synthetic-content label unless the owner set it on this post', async () => {
    const { api, conn, creds } = setup();
    await conn.publish(creds, target());
    expect(api.calls[0]!.body).not.toHaveProperty('ai_disclosures');
    await conn.publish(creds, target({ disclosure: { ai_disclosures: true } }));
    expect(api.calls[1]!.body).toMatchObject({ ai_disclosures: { values: ['AI_MODIFIED'] } });
  });

  it('uploads a video, waits for it, then makes the Pin', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target({ media: [video] }))).toMatchObject({ ok: true, platformPostId: '9001' });
    expect(api.calls.map((c) => `${c.method} ${new URL(c.url).host}${new URL(c.url).pathname}`)).toEqual([
      'POST api.pinterest.com/v5/media', 'GET storage.example.test/v.mp4', 'POST upload.example.test/',
      'GET api.pinterest.com/v5/media/777', 'GET api.pinterest.com/v5/media/777', 'POST api.pinterest.com/v5/pins',
    ]);
    const form = api.calls[2]!.body as FormData;
    expect(form.get('key')).toBe('uploads/1');
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(api.calls[2]!.headers).toEqual({}); // the upload address is signed; no Pinterest token goes there
    expect((api.calls[5]!.body as { media_source: unknown }).media_source).toEqual({ source_type: 'video_id', media_id: '777', cover_image_key_frame_time: 1 });
  });

  it('refuses before sending anything without a board, without the person’s pick, or with more than one item', async () => {
    const { api, conn, creds } = setup();
    for (const [t, code] of [
      [target({ overrides: { ...chosen, boardId: '' } }), 'pinterest.board_missing'],
      [target({ overrides: { ...chosen, consentGiven: undefined } }), 'pinterest.not_chosen'],
      [target({ media: [photo, photo], postType: 'carousel' }), 'pinterest.one_item'],
    ] as const) {
      const r = await conn.publish(creds, t);
      expect(r).toMatchObject({ ok: false, error: { code, mayHavePublished: false } });
    }
    expect(api.calls).toHaveLength(0);
  });

  it('sorts refusals: a lost token, a rate limit, and a server error after sending', async () => {
    const answer = (status: number, headers: Record<string, string> = {}) => () => new Response(JSON.stringify({ code: 2, message: 'nope' }), { status, headers });
    const cases: [number, Record<string, string>, object][] = [
      [401, {}, { class: 'user_fixable', code: 'pinterest.token_expired', affectsAccount: true }],
      [429, { 'x-ratelimit-reset': '30' }, { class: 'retryable', code: 'pinterest.rate_limited', retryAfterMs: 30_000 }],
      [500, {}, { class: 'retryable', code: 'pinterest.server_error_maybe_posted', mayHavePublished: true }],
      [404, {}, { class: 'user_fixable', code: 'pinterest.invalid_post', mayHavePublished: false }],
    ];
    for (const [status, headers, want] of cases) {
      const { conn, creds } = setup({ 'POST https://api.pinterest.com/v5/pins': answer(status, headers) });
      expect(await conn.publish(creds, target())).toMatchObject({ ok: false, error: want });
    }
  });

  it('a video Pinterest could not process is the owner’s to fix; one still processing is tried later', async () => {
    const failed = setup({ 'GET https://api.pinterest.com/v5/media/777': () => new Response(JSON.stringify({ status: 'failed' })) });
    expect(await failed.conn.publish(failed.creds, target({ media: [video] }))).toMatchObject({ ok: false, error: { class: 'user_fixable', mayHavePublished: false } });
    const slow = setup({ 'GET https://api.pinterest.com/v5/media/777': () => new Response(JSON.stringify({ status: 'processing' })) });
    expect(await slow.conn.publish(slow.creds, target({ media: [video] }))).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    expect(slow.api.calls.some((c) => c.url.endsWith('/pins'))).toBe(false);
  });

  it('reads a Pin back, and a missing one is not found', async () => {
    const { conn, creds } = setup();
    expect(await conn.getStatus(creds, '9001')).toEqual({ state: 'published', permalink: 'https://www.pinterest.com/pin/9001/' });
    expect(await conn.getStatus(creds, '404404')).toEqual({ state: 'not_found' });
    expect(conn.canFindExisting).toBe(false);
  });

  it('validate asks for a board, the person’s pick and a web link', () => {
    const { conn } = setup();
    expect(conn.validate(target())).toEqual([]);
    const codes = conn.validate(target({ overrides: { link: 'pinehill.example.test' } })).map((r) => r.code);
    expect(codes).toEqual(expect.arrayContaining(['consent.missing', 'pinterest.board_missing', 'pinterest.bad_link']));
  });
});

describe('Pinterest numbers', () => {
  it('reads impressions and saves for 90 days, comments and reactions for its life; a Pin that is gone gives none', async () => {
    const { api, conn, creds } = setup({
      'GET https://api.pinterest.com/v5/pins/9001/analytics': () => api.json(200, {
        ALL: { summary_metrics: { IMPRESSION: 240, SAVE: 20, SAVE_RATE: 0.08 }, lifetime_metrics: { TOTAL_COMMENTS: 3, TOTAL_REACTIONS: 12 }, daily_metrics: [] },
      }),
    });
    expect(await conn.fetchPostMetrics(creds, ['9001', '404404'])).toEqual({
      '9001': [
        { metric: 'views', value: 240, sourceField: 'IMPRESSION' },
        { metric: 'saves', value: 20, sourceField: 'SAVE' },
        { metric: 'comments', value: 3, sourceField: 'TOTAL_COMMENTS' },
        { metric: 'likes', value: 12, sourceField: 'TOTAL_REACTIONS' },
      ],
    });
    const q = new URL(api.calls.find((c) => c.url.includes('/9001/analytics'))!.url).searchParams;
    expect(Object.fromEntries(q)).toEqual({ start_date: '2026-09-15', end_date: '2026-12-14', metric_types: 'IMPRESSION,SAVE,TOTAL_COMMENTS,TOTAL_REACTIONS' });
  });
});

describe('Pinterest delete', () => {
  it('deletes a Pin with DELETE /v5/pins/{id}; one already gone counts as deleted; a refusal is thrown', async () => {
    const { api, conn, creds } = setup({ 'DELETE https://api.pinterest.com/v5/pins/9001': () => new Response(null, { status: 204 }) });
    await conn.deletePost(creds, '9001');
    expect(api.calls.at(-1)).toMatchObject({ method: 'DELETE', url: 'https://api.pinterest.com/v5/pins/9001' });
    await conn.deletePost(creds, '404404'); // the fake answers 404
    const refused = setup({ 'DELETE https://api.pinterest.com/v5/pins/9001': () => refused.api.json(403, { code: 29, message: 'not allowed' }) });
    await expect(refused.conn.deletePost(refused.creds, '9001')).rejects.toThrow();
  });
});
