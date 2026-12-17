// Contract tests: the X connector and sign-in against a doc-shaped fake API. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { XConnector, type XSpendGuard } from './connector';
import { pkceChallenge, refreshXToken, X_SCOPES, xAuthorizeUrl, XAuthError, xPlanMax, xSignIn, type XTokens } from './oauth';
import { X_PREMIUM_MAX } from '../thread';

const NOW = Date.UTC(2026, 11, 14, 15, 0);
const APP = { clientId: 'client-abc', clientSecret: 'secret-xyz' };
const REDIRECT = 'https://app.example.test/api/connect/x/callback';

interface Seen { method: string; path: string; body: unknown; auth: string | null }

/** A fake api.x.com: answers by path, records every call. `reply` overrides one path's answer. */
function fakeX(reply: Record<string, () => Response> = {}) {
  const seen: Seen[] = [];
  let statusPolls = 0;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const http = async (input: string, init: RequestInit = {}) => {
    const u = new URL(input);
    if (u.hostname === 'storage.example.test') return new Response(new Uint8Array(u.pathname.endsWith('.mp4') ? 9 * 1024 * 1024 : 1234));
    const body = typeof init.body === 'string' ? (init.body.startsWith('{') ? JSON.parse(init.body) : init.body) : init.body;
    const path = u.pathname + u.search;
    seen.push({ method: init.method ?? 'GET', path, body, auth: new Headers(init.headers).get('authorization') });
    const custom = reply[u.pathname];
    if (custom) return custom();
    if (u.pathname === '/2/oauth2/token') {
      const f = new URLSearchParams(String(init.body));
      if (f.get('code') === 'stale' || f.get('refresh_token') === 'dead') return json({ error: 'invalid_request', error_description: 'Value passed for the token was invalid.' }, 400);
      return json({ token_type: 'bearer', expires_in: 7200, access_token: 'access-2', refresh_token: 'refresh-2', scope: X_SCOPES.join(' ') });
    }
    if (u.pathname === '/2/users/me') return json({ data: { id: '1500000000000000001', name: 'Pine Hill Pottery', username: 'PineHillPottery', subscription_type: 'None' } });
    if (u.pathname === '/2/media/upload' && (init.method ?? 'GET') === 'GET') {
      statusPolls++;
      return json({ data: { id: '900', processing_info: statusPolls < 2 ? { state: 'in_progress', check_after_secs: 1 } : { state: 'succeeded' } } });
    }
    if (u.pathname === '/2/media/upload') return json({ data: { id: `70${seen.filter((s) => s.path === '/2/media/upload').length}` } });
    if (u.pathname === '/2/media/upload/initialize') return json({ data: { id: '900', expires_after_secs: 86400 } });
    if (/\/append$/.test(u.pathname)) return new Response(null, { status: 204 });
    if (/\/finalize$/.test(u.pathname)) return json({ data: { id: '900', processing_info: { state: 'pending', check_after_secs: 1 } } });
    if (u.pathname === '/2/media/metadata') return json({ data: { id: (body as { id: string }).id } });
    if (u.pathname === '/2/tweets') return json({ data: { id: '1800000000000000001', text: (body as { text?: string }).text ?? '' } }, 201);
    return json({ title: 'Not Found Error' }, 404);
  };
  return { http, seen, json };
}

function setup(reply: Record<string, () => Response> = {}, cap = 5) {
  const x = fakeX(reply);
  let used = 0;
  const spend: XSpendGuard & { used: () => number } = {
    reserve: async () => (used < cap ? (used++, { ok: true as const, month: '2026-12' }) : { ok: false as const, cap }),
    release: async () => { used = Math.max(0, used - 1); },
    used: () => used,
  };
  let t = NOW;
  const conn = new XConnector({
    sessions: async () => ({ userId: '1500000000000000001', username: 'PineHillPottery', accessToken: 'access-1' }),
    spend, fetch: x.http, now: () => t, sleep: async (ms) => { t += ms; }, mediaWaitMs: 30_000,
  });
  return { ...x, conn, spend, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg`, mime: 'image/jpeg', width: 1080, height: 1080, bytes: 1234 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4', mime: 'video/mp4', width: 1280, height: 720, bytes: 9 * 1024 * 1024, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});
const tweets = (seen: Seen[]) => seen.filter((s) => s.path === '/2/tweets');

describe('X sign-in', () => {
  it('sends the owner to X with PKCE (S256) and the five scopes', () => {
    const verifier = 'v'.repeat(43);
    const u = new URL(xAuthorizeUrl(APP.clientId, REDIRECT, 'state-1', verifier));
    expect(u.origin + u.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: 'code', client_id: 'client-abc', redirect_uri: REDIRECT, scope: 'tweet.read tweet.write users.read media.write offline.access',
      state: 'state-1', code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256',
    });
    expect(pkceChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('trades the code with the Basic header, then reads whose account it is', async () => {
    const x = fakeX();
    const { tokens: t, subscriptionType } = await xSignIn({ app: APP, redirectUri: REDIRECT, code: 'code-1', codeVerifier: 'v'.repeat(43), fetch: x.http, now: () => NOW });
    expect(t).toEqual({ userId: '1500000000000000001', username: 'PineHillPottery', accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: NOW + 7_200_000, scope: X_SCOPES.join(' ') });
    expect(subscriptionType).toBe('None');
    const token = x.seen[0]!;
    expect(token.auth).toBe(`Basic ${Buffer.from('client-abc:secret-xyz').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(String(token.body)))).toEqual({ grant_type: 'authorization_code', code: 'code-1', redirect_uri: REDIRECT, code_verifier: 'v'.repeat(43) });
    // The plan comes on the same account read: one call, nothing extra billed.
    expect(x.seen.filter((s) => s.path.startsWith('/2/users/me'))).toEqual([expect.objectContaining({ path: '/2/users/me?user.fields=subscription_type', auth: 'Bearer access-2' })]);
    await expect(xSignIn({ app: APP, redirectUri: REDIRECT, code: 'stale', codeVerifier: 'v'.repeat(43), fetch: x.http })).rejects.toBeInstanceOf(XAuthError);
  });

  it('signs in when X leaves media.write out of the token reply, and refuses without tweet.write', async () => {
    const tokenWith = (scope: string) => fakeX({
      '/2/oauth2/token': () => new Response(JSON.stringify({ token_type: 'bearer', expires_in: 7200, access_token: 'access-2', refresh_token: 'refresh-2', scope }), { status: 200 }),
    });
    const ok = await xSignIn({ app: APP, redirectUri: REDIRECT, code: 'code-1', codeVerifier: 'v'.repeat(43), fetch: tokenWith('tweet.read tweet.write users.read offline.access').http, now: () => NOW });
    expect(ok.tokens.accessToken).toBe('access-2');
    await expect(xSignIn({ app: APP, redirectUri: REDIRECT, code: 'code-1', codeVerifier: 'v'.repeat(43), fetch: tokenWith('tweet.read users.read offline.access').http }))
      .rejects.toMatchObject({ code: 'scope_missing' });
  });

  it('reads the plan at sign-in: Basic, Premium and Premium+ post long, None stays at 280', async () => {
    const plan = (subscription_type?: string) => fakeX({
      '/2/users/me': () => new Response(JSON.stringify({ data: { id: '1500000000000000001', username: 'PineHillPottery', ...(subscription_type ? { subscription_type } : {}) } }), { status: 200 }),
    });
    for (const [sub, max] of [['Premium', X_PREMIUM_MAX], ['PremiumPlus', X_PREMIUM_MAX], ['Basic', X_PREMIUM_MAX], ['None', null], [undefined, null]] as const) {
      const r = await xSignIn({ app: APP, redirectUri: REDIRECT, code: 'code-1', codeVerifier: 'v'.repeat(43), fetch: plan(sub).http, now: () => NOW });
      expect([sub, r.subscriptionType, xPlanMax(r.subscriptionType)]).toEqual([sub, sub ?? null, max]);
      expect(r.tokens).not.toHaveProperty('subscriptionType');
    }
  });

  it('refreshes with the saved refresh token and keeps the new one', async () => {
    const x = fakeX();
    const old: XTokens = { userId: '1', username: 'pinehillpottery', accessToken: 'a', refreshToken: 'refresh-1', expiresAt: NOW, scope: '' };
    const fresh = await refreshXToken(old, { app: APP, fetch: x.http, now: () => NOW });
    expect(fresh).toMatchObject({ userId: '1', accessToken: 'access-2', refreshToken: 'refresh-2', expiresAt: NOW + 7_200_000 });
    expect(Object.fromEntries(new URLSearchParams(String(x.seen[0]!.body)))).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    await expect(refreshXToken({ ...old, refreshToken: 'dead' }, { app: APP, fetch: x.http })).rejects.toMatchObject({ status: 400 });
  });
});

describe('X publishing', () => {
  it('posts words and links to the post', async () => {
    const { conn, creds, seen, spend } = setup();
    expect(await conn.publish(creds, target('Kiln day\r\nat Pine Hill'), 'k')).toEqual({
      ok: true, state: 'published', platformPostId: '1800000000000000001', permalink: 'https://x.com/PineHillPottery/status/1800000000000000001',
    });
    expect(tweets(seen)).toEqual([{ method: 'POST', path: '/2/tweets', body: { text: 'Kiln day\nat Pine Hill' }, auth: 'Bearer access-1' }]);
    expect(spend.used()).toBe(1);
  });

  it('uploads photos, adds alt text, and attaches them in order', async () => {
    const { conn, creds, seen } = setup();
    const r = await conn.publish(creds, target('New mugs', { postType: 'feed_image', media: [photo(1), photo(2)], overrides: { altText: ['Blue mug', ''] } }), 'k');
    expect(r.ok).toBe(true);
    expect(seen.filter((s) => s.path === '/2/media/upload')).toHaveLength(2);
    expect(seen.find((s) => s.path === '/2/media/metadata')!.body).toEqual({ id: '701', metadata: { alt_text: { text: 'Blue mug' } } });
    expect(tweets(seen)[0]!.body).toEqual({ text: 'New mugs', media: { media_ids: ['701', '702'] } });
  });

  it('sends a video in pieces and waits until X has prepared it', async () => {
    const { conn, creds, seen } = setup();
    const r = await conn.publish(creds, target('Wheel throwing', { postType: 'video', media: [video] }), 'k');
    expect(r.ok).toBe(true);
    expect(seen.find((s) => s.path === '/2/media/upload/initialize')!.body).toEqual({ media_type: 'video/mp4', total_bytes: 9 * 1024 * 1024, media_category: 'tweet_video' });
    expect(seen.filter((s) => s.path.endsWith('/append'))).toHaveLength(3);
    expect(seen.filter((s) => s.path.startsWith('/2/media/upload?command=STATUS&media_id=900'))).toHaveLength(2);
    expect(tweets(seen)[0]!.body).toEqual({ text: 'Wheel throwing', media: { media_ids: ['900'] } });
  });

  it('sends the synthetic-media field only when the owner ticked it', async () => {
    const { conn, creds, seen } = setup();
    await conn.publish(creds, target('Glaze test'), 'k');
    await conn.publish(creds, target('Glaze test two', { disclosure: { made_with_ai: true } }), 'k');
    expect(tweets(seen).map((s) => s.body)).toEqual([{ text: 'Glaze test' }, { text: 'Glaze test two', made_with_ai: true }]);
  });

  it('sends nothing at all when the monthly cap is 0 or used up, and says so plainly', async () => {
    const off = setup({}, 0);
    const r = await off.conn.publish(off.creds, target('Kiln day', { media: [photo(1)], postType: 'feed_image' }), 'k');
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'x.monthly_cap', mayHavePublished: false } });
    expect(!r.ok && r.error.ownerMessage).toMatch(/switched off on this site \(its monthly X post limit is 0\)/);
    expect(off.seen).toEqual([]);

    const one = setup({}, 1);
    expect((await one.conn.publish(one.creds, target('First'), 'k')).ok).toBe(true);
    const second = await one.conn.publish(one.creds, target('Second'), 'k');
    expect(!second.ok && second.error.ownerMessage).toMatch(/limit of 1 X posts this month is used up/);
    expect(tweets(one.seen)).toHaveLength(1);
  });

  it('gives the reservation back when nothing reached the post call, and keeps it once it did', async () => {
    const upFails = setup({ '/2/media/upload': () => new Response('{"title":"Service Unavailable"}', { status: 503 }) });
    const r = await upFails.conn.publish(upFails.creds, target('Mugs', { postType: 'feed_image', media: [photo(1)] }), 'k');
    expect(r).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    expect(upFails.spend.used()).toBe(0);

    const lost = setup({ '/2/tweets': () => { throw new TypeError('socket hang up'); } });
    const l = await lost.conn.publish(lost.creds, target('Mugs'), 'k');
    expect(l).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    expect(lost.spend.used()).toBe(1);
    expect(lost.conn.canFindExisting).toBe(false);

    // Alt text is a billed call, so once it went out the reservation is kept even though the post failed.
    const altThenFail = setup({ '/2/tweets': () => new Response('{"title":"Service Unavailable"}', { status: 503 }) });
    const a = await altThenFail.conn.publish(altThenFail.creds, target('Mugs', { postType: 'feed_image', media: [photo(1)], overrides: { altText: ['Blue mug'] } }), 'k');
    expect(a.ok).toBe(false);
    expect(altThenFail.seen.some((s) => s.path === '/2/media/metadata')).toBe(true);
    expect(altThenFail.spend.used()).toBe(1);
  });

  it('shows a 403 to the owner as it is, without a retry', async () => {
    const { conn, creds, json } = setup({ '/2/tweets': () => json({ title: 'Forbidden', detail: 'You are not permitted to perform this action.', status: 403 }, 403) });
    const r = await conn.publish(creds, target('Kiln day'), 'k');
    expect(r).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'x.forbidden', mayHavePublished: false } });
    expect(!r.ok && r.error.ownerMessage).toBe('X refused this post (403). X said: You are not permitted to perform this action.');
    expect(!r.ok && r.error.affectsAccount).toBeFalsy();
  });

  it('tells no credit and X spending limits apart from slowing down', async () => {
    const credit = setup({ '/2/tweets': () => new Response('{"title":"Payment Required"}', { status: 402 }) });
    expect(await credit.conn.publish(credit.creds, target('a'), 'k')).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'x.out_of_credit' } });
    const cap = setup({ '/2/tweets': () => new Response('{"title":"Too Many Requests","used":10,"cap":10}', { status: 429 }) });
    expect(await cap.conn.publish(cap.creds, target('a'), 'k')).toMatchObject({ ok: false, error: { class: 'user_fixable', code: 'x.usage_cap' } });
    const slow = setup({ '/2/tweets': () => new Response('{"title":"Too Many Requests"}', { status: 429, headers: { 'x-rate-limit-reset': String(NOW / 1000 + 60) } }) });
    expect(await slow.conn.publish(slow.creds, target('a'), 'k')).toMatchObject({ ok: false, error: { class: 'retryable', code: 'x.rate_limited', retryAfterMs: 60_000 } });
  });

  it('refuses before sending: two videos, five photos, nothing to post', async () => {
    const { conn, creds, seen, spend } = setup();
    expect(await conn.publish(creds, target('', { media: [video, video] }), 'k')).toMatchObject({ ok: false, error: { code: 'x.one_video' } });
    expect(await conn.publish(creds, target('', { media: [1, 2, 3, 4, 5].map(photo) }), 'k')).toMatchObject({ ok: false, error: { code: 'x.too_many_photos' } });
    expect(await conn.publish(creds, target('  '), 'k')).toMatchObject({ ok: false, error: { code: 'x.empty' } });
    const gif = { ...photo(9), mime: 'image/gif', url: 'https://storage.example.test/9.gif' };
    expect(await conn.publish(creds, target('', { media: [gif, photo(1)] }), 'k')).toMatchObject({ ok: false, error: { code: 'x.one_gif' } });
    expect(seen).toEqual([]);
    expect(spend.used()).toBe(0);
  });

  it('counts the words like X: a link is 23, an emoji 2', () => {
    const { conn } = setup();
    const link = `${'a'.repeat(256)} https://pinehillpottery.example.com/a/very/long/path/that/x/shortens`;
    expect(conn.validate(target(link))).toEqual([]);
    expect(conn.validate(target(`${'a'.repeat(257)} https://example.com`)).map((v) => v.code)).toEqual(['caption.too_long']);
    expect(conn.validate(target('🏺'.repeat(141))).map((v) => v.code)).toEqual(['caption.too_long']);
  });

  it('holds a long post to 280 unless the account has its own limit (X Premium)', () => {
    const { conn } = setup();
    const long = 'a'.repeat(400);
    expect(conn.validate(target(long))).toEqual([expect.objectContaining({ code: 'caption.too_long', severity: 'error' })]);
    expect(conn.validate(target(long, { overrides: { captionMax: X_PREMIUM_MAX } }))).toEqual([]);
    expect(conn.validate(target('a'.repeat(X_PREMIUM_MAX + 1), { overrides: { captionMax: X_PREMIUM_MAX } })).map((v) => v.code)).toEqual(['caption.too_long']);
  });

  it('sends a later part of a thread as a reply to the part before it', async () => {
    const { conn, creds, seen } = setup();
    await conn.publish(creds, target('Part two', { overrides: { replyTo: { id: '1800000000000000009', rootId: '1800000000000000001' } } }), 'k');
    expect(tweets(seen)[0]!.body).toEqual({ text: 'Part two', reply: { in_reply_to_tweet_id: '1800000000000000009' } });
  });
});

describe('X delete', () => {
  it('deletes one post with DELETE /2/tweets/:id; one already gone counts as deleted', async () => {
    const { conn, creds, seen, json } = setup({ '/2/tweets/1800000000000000001': () => json({ data: { deleted: true } }) });
    await conn.deletePost(creds, '1800000000000000001');
    expect(seen.at(-1)).toMatchObject({ method: 'DELETE', path: '/2/tweets/1800000000000000001', auth: 'Bearer access-1' });
    await conn.deletePost(creds, '1800000000000000002'); // the fake answers 404
  });

  it('throws when X refuses or does not say it was deleted', async () => {
    const refused = setup({ '/2/tweets/1': () => refused.json({ title: 'Forbidden' }, 403) });
    await expect(refused.conn.deletePost(refused.creds, '1')).rejects.toThrow();
    const unsure = setup({ '/2/tweets/1': () => unsure.json({ data: { deleted: false } }) });
    await expect(unsure.conn.deletePost(unsure.creds, '1')).rejects.toThrow(/did not say/);
  });
});

describe('X post numbers', () => {
  it('reads public_metrics for up to 100 posts a call and maps them to the measures Own Your Post shows', async () => {
    const x = setup({
      '/2/tweets': () => x.json({ data: [
        { id: '1800000000000000001', text: 'a', public_metrics: { impression_count: 812, like_count: 9, reply_count: 2, retweet_count: 1, quote_count: 1, bookmark_count: 3 } },
        { id: '1800000000000000002', text: 'b', public_metrics: { impression_count: 40, like_count: 0, reply_count: 0, retweet_count: 0 } },
      ], errors: [{ resource_id: '1800000000000000003', title: 'Not Found Error' }] }),
    });
    const out = await x.conn.fetchPostMetrics(x.creds, ['1800000000000000001', '1800000000000000002', '1800000000000000003', 'not-an-id']);
    const call = x.seen.at(-1)!;
    expect(call).toMatchObject({ method: 'GET', auth: 'Bearer access-1' });
    const q = new URL(`https://api.x.com${call.path}`).searchParams;
    expect(q.get('ids')).toBe('1800000000000000001,1800000000000000002,1800000000000000003');
    expect(q.get('tweet.fields')).toBe('public_metrics');
    expect(out['1800000000000000001']).toEqual([
      { metric: 'views', value: 812, sourceField: 'impression_count' },
      { metric: 'likes', value: 9, sourceField: 'like_count' },
      { metric: 'comments', value: 2, sourceField: 'reply_count' },
      { metric: 'shares', value: 2, sourceField: 'retweet_count+quote_count' },
      { metric: 'saves', value: 3, sourceField: 'bookmark_count' },
    ]);
    // quote_count missing: no shares number rather than one that is too small.
    expect(out['1800000000000000002']!.find((m) => m.metric === 'shares')!.value).toBeNull();
    expect(out['1800000000000000003']).toBeUndefined();
  });

  it('makes no call with nothing to read, and splits more than 100 posts into calls of 100', async () => {
    const x = setup({ '/2/tweets': () => x.json({ data: [] }) });
    expect(await x.conn.fetchPostMetrics(x.creds, [])).toEqual({});
    expect(x.seen).toHaveLength(0);
    await x.conn.fetchPostMetrics(x.creds, Array.from({ length: 150 }, (_, i) => String(1800000000000000000n + BigInt(i))));
    expect(x.seen.map((s) => new URL(`https://api.x.com${s.path}`).searchParams.get('ids')!.split(',').length)).toEqual([100, 50]);
  });

  it('passes a refusal on, so the reading run can wait or count the read', async () => {
    const x = setup({ '/2/tweets': () => x.json({ title: 'Payment Required' }, 402) });
    await expect(x.conn.fetchPostMetrics(x.creds, ['1800000000000000001'])).rejects.toThrow();
  });
});
