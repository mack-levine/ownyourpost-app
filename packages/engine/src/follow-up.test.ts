import { describe, expect, it } from 'vitest';
import type { Connector, PlatformError, PublishResult, TargetInput } from '@sentstamp/connectors';
import { followUpParts, runFollowUps, type FollowUpJob, type FollowUpOutcome, type FollowUpStore } from './follow-up';
import type { EngineAccount } from './types';

const ACCOUNT: EngineAccount = { id: 'a1', workspaceId: 'w', workspaceName: 'W', platform: 'x', handle: 'mack', status: 'active', tokenExpiresAt: null, publishMode: 'auto' };
const job = (over: Partial<FollowUpJob> = {}): FollowUpJob => ({
  targetId: 't1', accountId: 'a1', platform: 'x', parentId: 'p2', rootId: 'p1', body: 'Link: https://example.com', attempts: 1, firstDueAt: 1_000, ...over,
});

function harness(results: (PublishResult | Error)[], opts: { account?: EngineAccount | null; tokens?: boolean[] } = {}) {
  const sent: { input: TargetInput; key: string }[] = [];
  const finished: { id: string; o: FollowUpOutcome }[] = [];
  const tokens = [...(opts.tokens ?? [])];
  const conn = {
    capabilities: () => ({ platform: 'x' }),
    publish: async (_c: unknown, input: TargetInput, key: string) => {
      sent.push({ input, key });
      const r = results.shift();
      if (!r) throw new Error('no more answers');
      if (r instanceof Error) throw r;
      return r;
    },
    classifyError: (): PlatformError => ({ class: 'retryable', code: 'x.network', ownerMessage: 'X timed out.', ownerAction: '', mayHavePublished: true }),
  } as unknown as Connector;
  const jobs: FollowUpJob[] = [];
  const claims: number[] = [];
  let clock = 10_000;
  const store: FollowUpStore = {
    now: async () => clock,
    claim: async (limit) => { claims.push(limit); return jobs.splice(0, limit); },
    finish: async (id, o) => { finished.push({ id, o }); return true; },
    getAccount: async () => (opts.account === undefined ? ACCOUNT : opts.account),
    takeTokens: async () => (tokens.length && !tokens.shift() ? { ok: false, waitMs: 5_000 } : { ok: true }),
  };
  const run = (j: FollowUpJob[] | FollowUpJob, stopAt?: number) => {
    jobs.push(...(Array.isArray(j) ? j : [j]));
    return runFollowUps({ store, connector: () => conn, credentials: () => ({ accountId: 'a1', accessToken: async () => '' }), limits: () => [] }, { stopAt });
  };
  return { run, sent, finished, claims, tick: (ms: number) => { clock += ms; } };
}

const ok = (id: string): PublishResult => ({ ok: true, platformPostId: id, permalink: `https://x.com/mack/status/${id}`, state: 'published' });
const refused = (e: Partial<PlatformError>): PublishResult => ({ ok: false, error: { class: 'user_fixable', code: 'x.forbidden', ownerMessage: 'X said no.', ownerAction: 'Reconnect X.', mayHavePublished: false, ...e } });

describe('runFollowUps', () => {
  it('replies under the last part, as a text post, with a key of its own', async () => {
    const h = harness([ok('r1')]);
    expect(await h.run(job())).toBe(1);
    expect(h.sent).toEqual([{ key: 'followup:t1:0', input: expect.objectContaining({ caption: 'Link: https://example.com', postType: 'text', media: [], overrides: { replyTo: { id: 'p2', rootId: 'p1' } } }) }]);
    expect(h.finished).toEqual([{ id: 't1', o: { status: 'sent', replyIds: ['r1'], permalink: 'https://x.com/mack/status/r1' } }]);
  });

  it('chains a long reply, each part under the one before', async () => {
    const h = harness([ok('r1'), ok('r2')]);
    await h.run(job({ body: `${'a'.repeat(250)}. ${'b'.repeat(250)}.` }));
    expect(h.sent.map((s) => s.input.overrides.replyTo)).toEqual([{ id: 'p2', rootId: 'p1' }, { id: 'r1', rootId: 'p1' }]);
    expect(h.finished[0]!.o).toMatchObject({ status: 'sent', replyIds: ['r1', 'r2'] });
  });

  it('never sends again when the platform may have posted it, or when sending threw', async () => {
    const h = harness([refused({ class: 'retryable', mayHavePublished: true }), new Error('socket hang up')]);
    await h.run([job(), job({ targetId: 't2' })]);
    expect(h.finished.map((f) => f.o.status)).toEqual(['unknown', 'unknown']);
  });

  it('tries a definite, retryable refusal again later, up to the limit', async () => {
    const h = harness([refused({ class: 'retryable', code: 'x.rate_limited', retryAfterMs: 1_000 }), refused({ class: 'retryable' })]);
    await h.run([job(), job({ targetId: 't2', attempts: 5 })]);
    expect(h.finished[0]!.o).toMatchObject({ status: 'waiting', retryAt: 10_000 + 5 * 60_000 });
    expect(h.finished[1]!.o.status).toBe('failed');
  });

  it('fails with the platform’s words on a refusal, and says which parts went out', async () => {
    const h = harness([ok('r1'), refused({})]);
    await h.run(job({ body: `${'a'.repeat(250)}. ${'b'.repeat(250)}.` }));
    expect(h.finished[0]!.o).toMatchObject({ status: 'failed', replyIds: ['r1'], error: expect.stringMatching(/^Reply 1 of 2 went out\. Reply 2 did not\. X said no\./) });
  });

  it('waits for the posting limit without counting it as a try', async () => {
    const h = harness([], { tokens: [false] });
    await h.run(job());
    expect(h.sent).toEqual([]);
    expect(h.finished[0]!.o).toMatchObject({ status: 'waiting', retryAt: 16_000, notTried: true });
  });

  it('refuses unsupported platforms, broken or hand-posted accounts, and words that are far too long', async () => {
    const h1 = harness([]);
    await h1.run(job({ platform: 'instagram' }));
    const h2 = harness([], { account: { ...ACCOUNT, status: 'needs_reauth' } });
    await h2.run(job());
    const h3 = harness([], { account: { ...ACCOUNT, publishMode: 'assisted' } });
    await h3.run(job());
    const h4 = harness([]);
    await h4.run(job({ body: 'word '.repeat(400) }));
    for (const h of [h1, h2, h3, h4]) {
      expect(h.sent).toEqual([]);
      expect(h.finished[0]!.o.status).toBe('failed');
    }
  });
});

describe('runFollowUps claiming', () => {
  it('claims one reply at a time, and none once the run’s time is up', async () => {
    const h = harness([ok('r1'), ok('r2')]);
    expect(await h.run([job(), job({ targetId: 't2' })])).toBe(2);
    expect(h.claims).toEqual([1, 1, 1]);
    const late = harness([ok('r1')]);
    expect(await late.run(job(), 10_000)).toBe(0);
    expect(late.claims).toEqual([]);
  });
});

describe('followUpParts', () => {
  it('resolves tagged people and splits to the account’s own limit', () => {
    expect(followUpParts('Thanks @[Jane Doe]!', { platform: 'x', tags: { 'jane doe': 'janedoe' } })).toEqual(['Thanks @janedoe!']);
    expect(followUpParts('a '.repeat(200), { platform: 'x', captionMax: 25_000 })).toHaveLength(1);
    expect(followUpParts('   ', { platform: 'x' })).toBeNull();
  });
});

describe('Threads follow-ups', () => {
  const THREADS: EngineAccount = { ...ACCOUNT, platform: 'threads' };
  it('replies under the Threads post', async () => {
    const h = harness([ok('r1')], { account: THREADS });
    await h.run(job({ platform: 'threads' }));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.input.overrides).toEqual({ replyTo: { id: 'p2', rootId: 'p1' } });
    expect(h.finished[0]!.o.status).toBe('sent');
  });
  it('says to connect Threads again when the account has no reply permission yet', async () => {
    const h = harness([refused({ code: 'threads.permission_missing', ownerMessage: 'Threads says Own Your Post is not allowed to post to this account.' })], { account: THREADS });
    await h.run(job({ platform: 'threads' }));
    expect(h.finished[0]!.o).toEqual({ status: 'failed', replyIds: [], permalink: null, error: expect.stringMatching(/Connect Threads again on the Accounts page/) });
  });
  it('sends nothing when only the Threads container id is known', async () => {
    const h = harness([], { account: THREADS });
    await h.run(job({ platform: 'threads', parentId: 'container:c9', rootId: 'container:c9' }));
    expect(h.sent).toEqual([]);
    expect(h.finished[0]!.o).toEqual({ status: 'failed', replyIds: [], permalink: null, error: expect.stringMatching(/Reply in the Threads app/) });
  });
  it('stops a long reply as unknown when a part comes back without an id, so the next part never posts on its own', async () => {
    const h = harness([{ ok: true, platformPostId: undefined as unknown as string, state: 'published' }, ok('r2')], { account: THREADS });
    await h.run(job({ platform: 'threads', body: 'word '.repeat(150) }));
    expect(h.sent).toHaveLength(1);
    expect(h.finished[0]!.o.status).toBe('unknown');
  });
});
