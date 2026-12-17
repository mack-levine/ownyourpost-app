// Tagged people: @[Name] goes out as the account's platform handle (or the plain name), in a post and in each part
// of a thread, and the "did it go out?" check looks for the words as they went out.
import { captionHash, CAPABILITIES, validateTarget, type Connector, type PlatformError, type PublishResult, type TargetInput } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { PublishEngine } from './engine';
import { MemoryStore } from './memory-store';
import { newTarget } from './target';
import type { EngineAccount, JobQueue, PublishJob } from './types';
import type { BucketRule } from './limiter';

const T0 = Date.UTC(2026, 11, 14, 9, 0);
const MIN = 60_000;

type Fail = { at: number; error: PlatformError };
const refused = (mayHavePublished = false): PlatformError => ({
  class: 'permanent', code: 'bluesky.refused', ownerMessage: 'Bluesky refused it.', ownerAction: 'Press Retry.', mayHavePublished,
});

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


const JANE = { 'jane doe': 'jane.bsky.social' };

describe('tagged people', () => {
  it('writes the person’s handle on this platform', async () => {
    const w = await setup({ tags: JANE });
    await w.add('Thanks @[Jane Doe] for the glaze tips!');
    await w.advance(6 * MIN);
    expect(w.calls.map((c) => c.caption)).toEqual(['Thanks @jane.bsky.social for the glaze tips!']);
    expect((await w.t()).status).toBe('published');
  });

  it('matches the name however it is spaced or capitalised', async () => {
    const w = await setup({ tags: JANE });
    await w.add('Thanks @[ jane  DOE ]!');
    await w.advance(6 * MIN);
    expect(w.calls[0]!.caption).toBe('Thanks @jane.bsky.social!');
  });

  it('writes the plain name where the person has no handle here, or nobody is on the list', async () => {
    const w = await setup({ tags: { 'sam lee': 'sam.bsky.social' } });
    await w.add('Thanks @[Jane Doe] and @[Sam Lee]!');
    await w.advance(6 * MIN);
    expect(w.calls[0]!.caption).toBe('Thanks Jane Doe and @sam.bsky.social!');
    const v = await setup();
    await v.add('Thanks @[Jane Doe]!');
    await v.advance(6 * MIN);
    expect(v.calls[0]!.caption).toBe('Thanks Jane Doe!');
  });

  it('ignores a saved handle that can’t be one on this platform', async () => {
    const w = await setup({ tags: { 'jane doe': 'not a handle' } });
    await w.add('Thanks @[Jane Doe]!');
    await w.advance(6 * MIN);
    expect(w.calls[0]!.caption).toBe('Thanks Jane Doe!');
  });

  it('tags people in every part of a thread', async () => {
    const w = await setup({ tags: JANE });
    const parts = ['Kiln opening Saturday with @[Jane Doe].', 'Part two: mugs and bowls.', 'Thanks again @[Jane Doe].'];
    await w.add(parts.join(' '), parts);
    await w.advance(6 * MIN);
    expect(w.calls.map((c) => c.caption)).toEqual(['Kiln opening Saturday with @jane.bsky.social.', 'Part two: mugs and bowls.', 'Thanks again @jane.bsky.social.']);
  });

  it('finds a post whose answer was lost by its words as they went out, and never sends it twice', async () => {
    const w = await setup({ tags: JANE });
    w.fails.push({ at: 1, error: refused(true) });
    await w.add('Thanks @[Jane Doe]!');
    await w.advance(30 * MIN);
    expect(w.live.map((p) => p.text)).toEqual(['Thanks @jane.bsky.social!']);
    expect(w.calls).toHaveLength(1);
    expect((await w.t()).status).toBe('published');
  });

  it('still finds it when the handle changes while the answer is lost', async () => {
    const w = await setup({ tags: JANE });
    w.fails.push({ at: 1, error: refused(true) });
    await w.add('Thanks @[Jane Doe]!');
    await w.advance(6 * MIN);
    expect(w.calls).toHaveLength(1);
    // Jane's handle is changed on the People page before the engine checks.
    await w.store.seedAccount({ ...(await w.store.getAccount('acct'))!, tags: { 'jane doe': 'jane-new.bsky.social' } });
    await w.advance(30 * MIN);
    expect(w.calls).toHaveLength(1);
    expect(w.live.map((p) => p.text)).toEqual(['Thanks @jane.bsky.social!']);
    expect((await w.t()).status).toBe('published');
  });

  it('a thread whose answer was lost resumes with the words it started with', async () => {
    const w = await setup({ tags: JANE });
    const parts = ['One with @[Jane Doe].', 'Two.', 'Three, thanks @[Jane Doe].'];
    w.fails.push({ at: 2, error: refused(true) });
    await w.add(parts.join(' '), parts);
    await w.advance(6 * MIN);
    await w.store.seedAccount({ ...(await w.store.getAccount('acct'))!, tags: { 'jane doe': 'jane-new.bsky.social' } });
    await w.advance(30 * MIN);
    expect(w.live.map((p) => p.text)).toEqual(['One with @jane.bsky.social.', 'Two.', 'Three, thanks @jane-new.bsky.social.']);
    expect(new Set(w.live.map((p) => p.text)).size).toBe(3);
  });
});
