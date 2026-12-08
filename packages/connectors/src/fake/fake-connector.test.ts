import { beforeEach, describe, expect, it } from 'vitest';
import { PLATFORMS } from '../capabilities';
import { captionHash, idempotencyKey } from '../hash';
import type { AccountCredentials, PlatformError, PublishResult, Rendition, TargetInput } from '../types';
import { validateTarget } from '../validate';
import { FakeConnector, FakeNetworkError, type FakeConnectorOptions } from './fake-connector';
import type { Fault } from './scenarios';

const T0 = Date.parse('2026-11-01T15:00:00Z');
let clock = T0;
const now = () => clock;
beforeEach(() => { clock = T0; });

const creds = (accountId = 'acct-1'): AccountCredentials => ({ accountId, accessToken: async () => 'test-token' });
const img = (): Rendition => ({ assetId: 'a', specKey: 'k', url: 'https://fake.invalid/a', mime: 'image/jpeg', width: 1080, height: 1350, bytes: 400_000 });
let seq = 0;
const target = (o: Partial<TargetInput> = {}): TargetInput => ({
  targetId: `t${++seq}`, accountId: 'acct-1', postType: 'feed_image', caption: `Mailbox drop number ${seq}.`,
  overrides: {}, media: [img()], disclosure: {}, scheduledAt: new Date(T0).toISOString(), ...o,
});
const make = (o: FakeConnectorOptions = {}) => new FakeConnector({ now, ...o });
const scripted = (fault: Fault, o: FakeConnectorOptions = {}) => {
  const c = make(o);
  c.fakePlatform.script('acct-1', fault);
  return c;
};
const errorOf = (r: PublishResult): PlatformError => {
  if (r.ok) throw new Error('expected an error result');
  return r.error;
};
const window = (fromMs: number, toMs: number) => ({ windowStart: new Date(fromMs).toISOString(), windowEnd: new Date(toMs).toISOString() });

describe('FakeConnector: healthy path', () => {
  it('publishes, reads back and counts', async () => {
    const c = make();
    const t = target();
    const r = await c.publish(creds(), t, idempotencyKey(t.targetId, 0));
    expect(r).toMatchObject({ ok: true, state: 'published' });
    if (!r.ok) return;
    expect(await c.getStatus(creds(), r.platformPostId)).toMatchObject({ state: 'published' });
    expect(await c.readBack(creds(), r.platformPostId)).toEqual({ permalink: r.permalink });
    expect(c.fakePlatform.countByCaption('acct-1', captionHash(t.caption))).toBe(1);
    expect(c.fakePlatform.quotaUsage('acct-1')).toMatchObject({ publishCalls: 1, postsInWindow: 1 });
    expect(await c.getStatus(creds('someone-else'), r.platformPostId)).toEqual({ state: 'not_found' });
  });

  it('returns null from readBack where the platform has no read scope', async () => {
    const c = make({ platform: 'linkedin' });
    const t = target({ postType: 'text', media: [] });
    const r = await c.publish(creds(), t, 'k');
    expect(r.ok).toBe(true);
    if (r.ok) expect(await c.readBack(creds(), r.platformPostId)).toBeNull();
  });
});

describe('FakeConnector: failure modes', () => {
  it('rate limit is retryable with retryAfterMs and stores nothing', async () => {
    const c = scripted({ kind: 'rate_limit', retryAfterMs: 120_000 });
    const e = errorOf(await c.publish(creds(), target(), 'k'));
    expect(e).toMatchObject({ class: 'retryable', code: 'fake.rate_limited', retryAfterMs: 120_000, mayHavePublished: false });
    expect(e.ownerAction).toContain('2 minutes');
    expect(c.fakePlatform.livePosts()).toHaveLength(0);
  });

  it('a 503 never published', async () => {
    const c = scripted({ kind: 'server_error', mayHavePublished: false });
    expect(errorOf(await c.publish(creds(), target(), 'k'))).toMatchObject({ class: 'retryable', mayHavePublished: false });
    expect(c.fakePlatform.livePosts()).toHaveLength(0);
  });

  it('a 500 that stored the post is found by findExisting', async () => {
    const c = scripted({ kind: 'server_error', mayHavePublished: true, stored: true });
    const t = target();
    expect(errorOf(await c.publish(creds(), t, 'k'))).toMatchObject({ class: 'retryable', code: 'fake.server_error_maybe_posted', mayHavePublished: true });
    const found = await c.findExisting(creds(), { captionHash: captionHash(t.caption), ...window(T0 - 60_000, T0 + 60_000) });
    expect(found).not.toBeNull();
  });

  it('a 500 that did not store the post leaves nothing to find', async () => {
    const c = scripted({ kind: 'server_error', mayHavePublished: true, stored: false });
    const t = target();
    expect(errorOf(await c.publish(creds(), t, 'k')).mayHavePublished).toBe(true);
    expect(await c.findExisting(creds(), { captionHash: captionHash(t.caption), ...window(T0 - 60_000, T0 + 60_000) })).toBeNull();
  });

  it('slow processing returns processing N times, then published', async () => {
    const c = scripted({ kind: 'processing', checks: 3 });
    const r = await c.publish(creds(), target(), 'k');
    expect(r).toMatchObject({ ok: true, state: 'processing' });
    if (!r.ok) return;
    expect(await c.readBack(creds(), r.platformPostId)).toBeNull();
    for (let i = 0; i < 3; i++) expect(await c.getStatus(creds(), r.platformPostId)).toEqual({ state: 'processing' });
    expect(await c.getStatus(creds(), r.platformPostId)).toMatchObject({ state: 'published' });
    expect(await c.readBack(creds(), r.platformPostId)).not.toBeNull();
  });

  it('partial carousel failure publishes nothing and names the item', async () => {
    const c = scripted({ kind: 'partial_carousel', failedIndex: 1 });
    const e = errorOf(await c.publish(creds(), target({ postType: 'carousel', media: [img(), img(), img()] }), 'k'));
    expect(e).toMatchObject({ class: 'retryable', code: 'fake.carousel_item_failed', mayHavePublished: false });
    expect(e.ownerMessage).toContain('Item 2 of the carousel');
    expect(c.fakePlatform.livePosts()).toHaveLength(0);
  });

  it('partial carousel fault does nothing to a single-item post', async () => {
    const c = scripted({ kind: 'partial_carousel' });
    expect(await c.publish(creds(), target(), 'k')).toMatchObject({ ok: true });
  });

  it('token expiry mid-upload is user-fixable and sticks until refresh', async () => {
    const c = scripted({ kind: 'token_expired' });
    expect(errorOf(await c.publish(creds(), target(), 'k1'))).toMatchObject({ class: 'user_fixable', code: 'fake.token_expired', ownerAction: 'Reconnect it, then press Retry.' });
    expect(errorOf(await c.publish(creds(), target(), 'k2')).class).toBe('user_fixable');
    expect(await c.publish(creds('acct-2'), target({ accountId: 'acct-2' }), 'k3')).toMatchObject({ ok: true });
    await c.refresh('acct-1');
    expect(await c.publish(creds(), target(), 'k4')).toMatchObject({ ok: true });
    expect(c.fakePlatform.livePosts()).toHaveLength(2);
  });

  it('media out of spec is system-fixable', async () => {
    const c = scripted({ kind: 'media_out_of_spec' });
    expect(errorOf(await c.publish(creds(), target(), 'k'))).toMatchObject({ class: 'system_fixable', mayHavePublished: false });
  });

  it('policy hold reports policy_hold while held, then clears', async () => {
    const c = scripted({ kind: 'policy_hold', checks: 2 }, { platform: 'tiktok' });
    const t = target({ postType: 'video', media: [{ ...img(), mime: 'video/mp4', width: 1080, height: 1920, durationMs: 30_000 }], overrides: { privacyLevel: 'SELF_ONLY', consentGiven: true } });
    const r = await c.publish(creds(), t, 'k');
    expect(r).toMatchObject({ ok: true, state: 'processing' });
    if (!r.ok) return;
    for (let i = 0; i < 2; i++) {
      const s = await c.getStatus(creds(), r.platformPostId);
      expect(s.state).toBe('processing');
      expect(s.error).toMatchObject({ class: 'policy_hold', code: 'fake.spam_review' });
    }
    expect(await c.getStatus(creds(), r.platformPostId)).toMatchObject({ state: 'published' });
  });

  it('forced disclosure blocks unless the owner turned the label on', async () => {
    const c = make();
    c.fakePlatform.script('acct-1', { kind: 'forced_disclosure' }, { kind: 'forced_disclosure' });
    const e = errorOf(await c.publish(creds(), target(), 'k1'));
    expect(e).toMatchObject({ class: 'forced_disclosure', mayHavePublished: false });
    expect(e.ownerMessage).not.toMatch(/\bAI\b/);
    expect(await c.publish(creds(), target({ disclosure: { is_ai_generated: true } }), 'k2')).toMatchObject({ ok: true });
  });

  it('permanent error is permanent', async () => {
    const c = scripted({ kind: 'permanent' });
    expect(errorOf(await c.publish(creds(), target(), 'k'))).toMatchObject({ class: 'permanent', mayHavePublished: false });
  });

  it('refuses what the real platform would refuse', async () => {
    const c = make({ platform: 'x' });
    const long = errorOf(await c.publish(creds(), target({ postType: 'text', media: [], caption: 'x'.repeat(300) }), 'k1'));
    expect(long).toMatchObject({ class: 'user_fixable', code: 'fake.invalid_post' });
    expect(long.ownerMessage).toContain('X counts this caption');
    const big = errorOf(await c.publish(creds(), target({ media: [{ ...img(), bytes: 9_000_000 }] }), 'k2'));
    expect(big.class).toBe('system_fixable');
  });

  it('enforces a post quota with a retry time', async () => {
    const c = make({ scenario: 'tight_quota' });
    for (let i = 0; i < 5; i++) {
      clock += 60_000;
      expect(await c.publish(creds(), target(), `k${i}`)).toMatchObject({ ok: true });
    }
    const e = errorOf(await c.publish(creds(), target(), 'k5'));
    expect(e).toMatchObject({ class: 'retryable', code: 'fake.quota_exceeded' });
    expect(e.retryAfterMs).toBe(86_400_000 - 4 * 60_000);
    expect(await c.readQuota(creds())).toContainEqual(expect.objectContaining({ bucket: 'posts', used: 5, limit: 5 }));
  });

  it('per-account behavior and per-target scripts', async () => {
    const c = make({ accounts: { 'acct-2': { faultRates: { permanent: 1 } } } });
    expect(await c.publish(creds(), target(), 'k1')).toMatchObject({ ok: true });
    expect(errorOf(await c.publish(creds('acct-2'), target({ accountId: 'acct-2' }), 'k2')).class).toBe('permanent');
    c.fakePlatform.script('acct-1', { kind: 'permanent' });
    const t = target();
    c.fakePlatform.scriptTarget(t.targetId, { kind: 'rate_limit' });
    expect(errorOf(await c.publish(creds(), t, 'k3')).class).toBe('retryable');
    expect(errorOf(await c.publish(creds(), target(), 'k4')).class).toBe('permanent');
  });
});

describe('FakeConnector: posted but response lost', () => {
  it('error result: the post exists, findExisting finds exactly one, getStatus confirms', async () => {
    const c = scripted({ kind: 'lost_response', via: 'error' });
    const t = target();
    const hash = captionHash(t.caption);
    const e = errorOf(await c.publish(creds(), t, idempotencyKey(t.targetId, 0)));
    expect(e).toMatchObject({ class: 'retryable', code: 'fake.response_lost', mayHavePublished: true });

    clock += 5 * 60_000;
    const found = await c.findExisting(creds(), { captionHash: hash, ...window(T0 - 10 * 60_000, clock) });
    expect(found).not.toBeNull();
    expect(c.fakePlatform.countByCaption('acct-1', hash)).toBe(1);
    expect(c.fakePlatform.livePosts().filter((p) => p.captionHash === hash)).toHaveLength(1);
    expect(await c.getStatus(creds(), found!.platformPostId)).toMatchObject({ state: 'published' });
    expect(c.fakePlatform.duplicates()).toEqual([]);
  });

  it('thrown network error: classifyError says it may have published, and the post is findable', async () => {
    const c = scripted({ kind: 'lost_response', via: 'throw' });
    const t = target();
    let thrown: unknown;
    await c.publish(creds(), t, 'k').catch((e: unknown) => { thrown = e; });
    expect(thrown).toBeInstanceOf(FakeNetworkError);
    expect(c.classifyError({ thrown })).toMatchObject({ class: 'retryable', mayHavePublished: true });
    expect(await c.findExisting(creds(), { captionHash: captionHash(t.caption), ...window(T0, T0) })).not.toBeNull();
  });

  it('findExisting respects window, caption and account', async () => {
    const c = make();
    const t = target();
    await c.publish(creds(), t, 'k');
    const hash = captionHash(t.caption);
    expect(await c.findExisting(creds(), { captionHash: hash, ...window(T0 + 1, T0 + 60_000) })).toBeNull();
    expect(await c.findExisting(creds(), { captionHash: captionHash('other'), ...window(T0 - 1, T0 + 1) })).toBeNull();
    expect(await c.findExisting(creds('acct-2'), { captionHash: hash, ...window(T0 - 1, T0 + 1) })).toBeNull();
    expect(captionHash(` ${t.caption}\n`)).toBe(hash);
  });
});

describe('FakeConnector: idempotency', () => {
  it('off by default: resending the same key after a lost response duplicates the post', async () => {
    const c = scripted({ kind: 'lost_response', via: 'error' });
    const t = target();
    const key = idempotencyKey(t.targetId, 0);
    await c.publish(creds(), t, key);
    const r2 = await c.publish(creds(), t, key);
    expect(r2.ok).toBe(true);
    expect(c.fakePlatform.countByCaption('acct-1', captionHash(t.caption))).toBe(2);
    expect(c.fakePlatform.duplicates()).toEqual([expect.objectContaining({ accountId: 'acct-1', count: 2 })]);
  });

  it('on: the same key returns the existing post', async () => {
    const c = scripted({ kind: 'lost_response', via: 'error' }, { behavior: { honorIdempotency: true } });
    const t = target();
    const key = idempotencyKey(t.targetId, 0);
    await c.publish(creds(), t, key);
    const r2 = await c.publish(creds(), t, key);
    expect(r2).toMatchObject({ ok: true, state: 'published', platformPostId: c.fakePlatform.livePosts()[0]!.platformPostId });
    expect(c.fakePlatform.countByCaption('acct-1', captionHash(t.caption))).toBe(1);
    expect(c.fakePlatform.duplicates()).toEqual([]);
  });
});

describe('FakeConnector: determinism', () => {
  const run = async (seed: number, order: 'forward' | 'reverse' = 'forward', behavior = {}) => {
    clock = T0;
    const c = make({ seed, scenario: 'chaos', behavior });
    const idx = Array.from({ length: 300 }, (_, i) => i);
    if (order === 'reverse') idx.reverse();
    const out: Record<string, string> = {};
    for (const i of idx) {
      const t = target({ targetId: `t${i}`, accountId: `a${i % 10}`, caption: `Post ${i}`, postType: i % 3 === 0 ? 'carousel' : 'feed_image', media: i % 3 === 0 ? [img(), img()] : [img()] });
      const r = await c.publish(creds(t.accountId), t, idempotencyKey(t.targetId, 0)).catch(() => 'thrown' as const);
      out[t.targetId] = r === 'thrown' ? r : r.ok ? `${r.state}:${r.platformPostId}` : `${r.error.code}:${r.error.mayHavePublished}`;
    }
    return { out, posts: c.fakePlatform.allPosts().map((p) => `${p.platformPostId}:${p.state}`).sort() };
  };

  it('same seed gives the same outcomes and ids; another seed differs', async () => {
    const a = await run(7);
    const b = await run(7);
    expect(a).toEqual(b);
    expect((await run(8)).out).not.toEqual(a.out);
  });

  it('outcomes per target do not depend on call order (no sticky state)', async () => {
    const b = { stickyTokenExpiry: false };
    expect((await run(11, 'forward', b)).out).toEqual((await run(11, 'reverse', b)).out);
  });

  it('chaos covers every failure class', async () => {
    const { out } = await run(3, 'forward', { stickyTokenExpiry: false });
    const seen = new Set(Object.values(out).map((v) => v.split(':')[0]));
    for (const code of ['published', 'processing', 'thrown', 'fake.rate_limited', 'fake.server_error', 'fake.response_lost', 'fake.token_expired', 'fake.media_out_of_spec']) {
      expect(seen).toContain(code);
    }
  });
});

describe('FakeConnector: classifyError', () => {
  const c = make();
  it('maps unknown codes conservatively', () => {
    expect(c.classifyError({ status: 418, body: { code: 'teapot', message: 'no' } })).toMatchObject({ class: 'permanent', code: 'fake.unknown', platformCode: 'teapot', mayHavePublished: false });
    expect(c.classifyError({ status: 502 })).toMatchObject({ class: 'retryable', mayHavePublished: true });
    expect(c.classifyError({ status: 429 })).toMatchObject({ class: 'retryable', mayHavePublished: false });
    expect(c.classifyError({ thrown: new Error('boom') })).toMatchObject({ class: 'retryable', mayHavePublished: true });
    expect(c.classifyError({ thrown: new FakeNetworkError(false) })).toMatchObject({ class: 'retryable', mayHavePublished: false });
  });

  it('every error carries an owner sentence and one action', () => {
    const codes = ['rate_limited', 'quota_exceeded', 'server_error', 'response_lost', 'carousel_item_failed', 'token_expired', 'media_out_of_spec', 'invalid_post', 'disclosure_required', 'spam_review', 'rejected', 'mystery'];
    for (const code of codes) {
      for (const status of [400, 503, 504]) {
        const e = c.classifyError({ status, body: { code, message: 'Raw platform text.' } });
        expect(e.ownerMessage).toMatch(/^[A-Z].*\.$/);
        expect(e.ownerAction).toMatch(/^[A-Z].*\.$/);
        expect(`${e.ownerMessage} ${e.ownerAction}`).not.toMatch(/\bAI\b/);
      }
    }
  });
});

describe('FakeConnector: media and metrics', () => {
  it('prepareMedia returns renditions that pass every platform spec', async () => {
    for (const platform of PLATFORMS) {
      const c = make({ platform });
      for (const pt of c.capabilities().postTypes) {
        for (let i = 0; i < pt.media.specs.length; i++) {
          const r = await c.prepareMedia('asset-1', `${pt.type}:${i}`);
          const media = Array.from({ length: Math.max(1, pt.media.min) }, () => r);
          const problems = validateTarget(c.capabilities(), target({ postType: pt.type, media, caption: 'Hi.', overrides: { title: 'Title' } }))
            .filter((v) => v.code.startsWith('media.'));
          expect(problems, `${platform} ${pt.type}:${i}`).toEqual([]);
        }
      }
    }
  });

  it('metrics are deterministic', async () => {
    const c1 = make({ seed: 5 });
    const c2 = make({ seed: 5 });
    const t = target({ targetId: 'same' });
    const r1 = await c1.publish(creds(), t, 'k');
    const r2 = await c2.publish(creds(), t, 'k');
    if (!r1.ok || !r2.ok) throw new Error('expected success');
    expect(r1.platformPostId).toBe(r2.platformPostId);
    expect(await c1.fetchPostMetrics(creds(), [r1.platformPostId])).toEqual(await c2.fetchPostMetrics(creds(), [r2.platformPostId]));
    await c1.deletePost(creds(), r1.platformPostId);
    expect(await c1.getStatus(creds(), r1.platformPostId)).toEqual({ state: 'not_found' });
  });

  it('connect flow returns accounts from the callback', async () => {
    const c = make();
    expect(await c.connectUrl('ws-1', 'st')).toContain('state=st');
    const { accounts } = await c.handleCallback(new URLSearchParams({ accounts: 'a,b' }));
    expect(accounts.map((a) => a.platformAccountId)).toEqual(['a', 'b']);
  });
});
