// Threads: parts go out in order as replies, a failure says which parts went out, and a retry never re-sends one.
import { captionHash, CAPABILITIES, validateTarget, type Connector, type PlatformError, type PublishResult, type TargetInput } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { PublishEngine, postedParts } from './engine';
import { MemoryStore } from './memory-store';
import { newTarget } from './target';
import type { EngineAccount, JobQueue, PublishJob } from './types';
import type { BucketRule } from './limiter';

const T0 = Date.UTC(2026, 11, 14, 9, 0);
const MIN = 60_000;
const PARTS = ['Kiln opening Saturday, part one.', 'Part two: mugs and bowls.', 'Part three: see you at ten.'];

type Fail = { at: number; error: PlatformError };
const refused = (mayHavePublished = false): PlatformError => ({
  class: 'permanent', code: 'bluesky.refused', ownerMessage: 'Bluesky refused it.', ownerAction: 'Press Retry.', mayHavePublished,
});
const retryable: PlatformError = { class: 'retryable', code: 'bluesky.down', ownerMessage: 'Bluesky is down.', ownerAction: '', mayHavePublished: false };

async function setup(account: Partial<EngineAccount> = {}, limits: BucketRule[] = []) {
  let now = T0;
  const store = new MemoryStore(() => now);
  const calls: { caption: string; replyTo: unknown; key: string; media: number }[] = [];
  const live: { id: string; text: string }[] = [];
  const fails: Fail[] = [];
  let seq = 0;
  const conn = {
    capabilities: () => CAPABILITIES.bluesky,
    validate: (t: TargetInput) => validateTarget(CAPABILITIES.bluesky, t),
    publish: async (_c: unknown, t: TargetInput, key: string): Promise<PublishResult> => {
      calls.push({ caption: t.caption, replyTo: t.overrides.replyTo, key, media: t.media.length });
      const f = fails.find((x) => x.at === calls.length);
      if (f) {
        // A lost answer: the part did go up.
        if (f.error.mayHavePublished) live.push({ id: `post${++seq}`, text: t.caption });
        return { ok: false, error: f.error };
      }
      const id = `post${++seq}`;
      live.push({ id, text: t.caption });
      return { ok: true, platformPostId: id, permalink: `https://bsky.app/p/${id}`, state: 'published' };
    },
    readBack: async (_c: unknown, id: string) => ({ permalink: `https://bsky.app/p/${id}` }),
    findExisting: async (_c: unknown, q: { captionHash: string }) => {
      const p = live.find((x) => captionHash(x.text) === q.captionHash);
      return p ? { platformPostId: p.id } : null;
    },
    readQuota: async () => [],
    classifyError: () => refused(),
  } as unknown as Connector;
  const jobs: { job: PublishJob; runAt: number; done: boolean }[] = [];
  const queue: JobQueue = { enqueue: async (job, runAt, key) => { jobs.push({ job, runAt, done: false }); return key; }, isLive: async () => false };
  const engine = new PublishEngine({
    store, queue, connector: () => conn,
    credentials: (a) => ({ accountId: a.id, accessToken: async () => 'test-token' }),
    notifier: { send: async () => true }, rng: () => 0.5, newToken: () => `tok${now}`,
    config: { limits: () => limits },
  });
  await store.seedAccount({ id: 'acct', workspaceId: 'ws', workspaceName: 'Pine Hill Pottery', platform: 'bluesky', handle: 'pinehill.bsky.social', status: 'active', tokenExpiresAt: null, ...account });
  return {
    store, engine, calls, live, fails,
    async add(caption: string, parts?: string[]) {
      await store.seedTarget(newTarget({
        id: 't1', postId: 'p1', workspaceId: 'ws', accountId: 'acct', caption, postType: 'text', scheduledAt: T0 + 5 * MIN,
        overrides: parts ? { parts } : {},
      }));
      await engine.scheduled('t1');
    },
    async advance(ms: number) {
      const end = now + ms;
      while (now < end) {
        now += 10_000;
        for (const j of jobs.filter((x) => !x.done && x.runAt <= now)) { j.done = true; await engine.runJob(j.job); }
        if (now % MIN === 0) await engine.sweep();
      }
    },
    t: async () => (await store.getTarget('t1'))!,
  };
}

describe('threads', () => {
  it('posts every part in order, each a reply to the one before', async () => {
    const w = await setup();
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(6 * MIN);
    expect(w.calls.map((c) => c.caption)).toEqual(PARTS);
    expect(w.calls.map((c) => c.replyTo)).toEqual([undefined, { id: 'post1', rootId: 'post1' }, { id: 'post2', rootId: 'post1' }]);
    expect(new Set(w.calls.map((c) => c.key)).size).toBe(3);
    const t = await w.t();
    expect(t).toMatchObject({ status: 'published', platformPostId: 'post1', permalink: 'https://bsky.app/p/post1' });
    expect(postedParts(t.overrides).map((p) => p.id)).toEqual(['post1', 'post2', 'post3']);
  });

  it('a later part failing says exactly which parts went out, and Retry sends only the rest', async () => {
    const w = await setup();
    w.fails.push({ at: 3, error: refused() });
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(6 * MIN);
    const t = await w.t();
    expect(t.status).toBe('failed');
    expect(t.lastError?.message).toBe('Parts 1 to 2 of 3 went out; part 3 did not. Bluesky refused it.');
    expect(t.lastError?.action).toBe('Press Retry. Only the parts that did not go out are sent again.');
    expect(postedParts(t.overrides).map((p) => p.id)).toEqual(['post1', 'post2']);

    expect(await w.engine.retry('t1', { kind: 'user', id: null })).toBe(true);
    await w.advance(MIN);
    expect(w.calls.map((c) => c.caption)).toEqual([...PARTS, PARTS[2]]);
    expect(w.calls[3]!.replyTo).toEqual({ id: 'post2', rootId: 'post1' });
    expect(await w.t()).toMatchObject({ status: 'published', platformPostId: 'post1' });
    expect(w.live.map((p) => p.text)).toEqual(PARTS); // each part once
  });

  it('a short outage between parts resumes after the last part that went out', async () => {
    const w = await setup();
    w.fails.push({ at: 2, error: retryable });
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(6 * MIN);
    await w.advance(10 * MIN);
    expect((await w.t()).status).toBe('published');
    expect(w.calls.map((c) => c.caption)).toEqual([PARTS[0], PARTS[1], PARTS[1], PARTS[2]]);
    expect(w.live.map((p) => p.text)).toEqual(PARTS);
  });

  it('a lost answer on a later part is found, not posted twice', async () => {
    const w = await setup();
    w.fails.push({ at: 2, error: refused(true) });
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(5 * MIN + 30_000);
    expect((await w.t()).status).toBe('outcome_unknown');
    await w.advance(5 * MIN);
    expect(await w.t()).toMatchObject({ status: 'published', platformPostId: 'post1' });
    expect(w.live.map((p) => p.text)).toEqual(PARTS);
    expect(w.calls[2]!.replyTo).toEqual({ id: 'post2', rootId: 'post1' });
  });

  it('stops sending parts once another try has taken the thread over', async () => {
    const w = await setup();
    w.store.saveThreadProgress = async () => false;
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(5 * MIN + 10_000);
    expect(w.calls.map((c) => c.caption)).toEqual([PARTS[0]]);
  });

  it('holds a thread with two parts that say the same thing, so a lost answer can never mix them up', async () => {
    const w = await setup();
    const same = ['Same words.', 'Same words.', 'Last part.'];
    await w.add(same.join(' '), same);
    await w.advance(6 * MIN);
    expect((await w.t()).status).toBe('at_risk');
    expect(w.calls).toEqual([]);
  });

  it('each part takes its own rate-limit token; the rest waits for the limit, then goes out once', async () => {
    const w = await setup({}, [{ key: 'account:acct:posts', capacity: 2, refillPerMs: 1 / MIN }]);
    await w.add(PARTS.join(' '), PARTS);
    await w.advance(5 * MIN + 10_000);
    expect(w.calls.map((c) => c.caption)).toEqual([PARTS[0], PARTS[1]]);
    expect((await w.t()).lastError?.message).toMatch(/^Parts 1 to 2 of 3 went out; part 3 did not\./);
    await w.advance(10 * MIN);
    expect(await w.t()).toMatchObject({ status: 'published', platformPostId: 'post1' });
    expect(w.live.map((p) => p.text)).toEqual(PARTS);
  });

  it("checks each part against the account's own limit before posting", async () => {
    const long = 'a'.repeat(400);
    const tooLong = await setup();
    await tooLong.add(long);
    expect((await tooLong.t()).status).toBe('at_risk');
    const roomy = await setup({ captionMax: 1000 }); // a Mastodon-style server limit, here on a test account
    await roomy.add(long);
    await roomy.advance(6 * MIN);
    expect((await roomy.t()).status).not.toBe('at_risk');
  });
});
