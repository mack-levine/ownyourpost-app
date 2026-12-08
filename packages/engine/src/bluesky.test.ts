// The engine driving the real Bluesky connector against the fake PDS.
import { appPasswordSession, BlueskyConnector, FAKE_PDS, FakePds, loginWithAppPassword } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { PublishEngine } from './engine';
import { MemoryStore } from './memory-store';
import { newTarget } from './target';
import type { JobQueue, PublishJob } from './types';

const T0 = Date.UTC(2026, 10, 2, 14, 0);
const MIN = 60_000;

async function setup() {
  let now = T0;
  const pds = new FakePds();
  const session = appPasswordSession(await loginWithAppPassword('zip', 'app-pass-test', { service: FAKE_PDS, fetch: pds.fetch }), { fetch: pds.fetch });
  const conn = new BlueskyConnector({ sessions: async () => session, fetch: pds.fetch, now: () => now });
  const store = new MemoryStore(() => now);
  const jobs: { job: PublishJob; runAt: number; done: boolean; key: string }[] = [];
  const queue: JobQueue = {
    enqueue: async (job, runAt, key) => { jobs.push({ job, runAt, key, done: false }); return key; },
    isLive: async (id) => jobs.some((j) => j.key === id && !j.done),
  };
  const engine = new PublishEngine({
    store, queue, connector: () => conn, credentials: (a) => ({ accountId: a.id, accessToken: async () => '' }),
    notifier: { send: async () => true }, rng: () => 0.5, newToken: () => `tok${Math.random()}`,
  });
  await store.seedAccount({ id: 'acct', workspaceId: 'ws', workspaceName: 'Night Owl', platform: 'bluesky', handle: 'nightowl', status: 'active', tokenExpiresAt: null });
  const add = async (id: string, caption: string) => {
    await store.seedTarget(newTarget({ id, postId: `p-${id}`, workspaceId: 'ws', accountId: 'acct', caption, postType: 'text', scheduledAt: T0 + 5 * MIN }));
    await engine.scheduled(id);
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + 10_000);
      for (const j of jobs.filter((x) => !x.done && x.runAt <= now)) { j.done = true; await engine.runJob(j.job); }
      if (now % MIN === 0) await engine.sweep();
    }
  };
  return { pds, store, add, advance };
}

describe('engine + Bluesky connector', () => {
  it('publishes and confirms by reading the post back', async () => {
    const w = await setup();
    await w.add('t1', 'Week 9 picks are in. #Night Owl');
    await w.advance(6 * MIN);
    expect(await w.store.getTarget('t1')).toMatchObject({ status: 'published', confirmation: 'read_back' });
    expect(w.pds.records.size).toBe(1);
  });

  it('a gateway timeout after Bluesky saved the post ends as one post, found by the search', async () => {
    const w = await setup();
    w.pds.fail('com.atproto.repo.createRecord', { status: 504, body: { error: 'GatewayTimeout' }, afterWrite: true });
    await w.add('t1', 'Trade deadline thoughts');
    await w.advance(5 * MIN + 30_000);
    expect((await w.store.getTarget('t1'))?.status).toBe('outcome_unknown');
    await w.advance(5 * MIN);
    expect(await w.store.getTarget('t1')).toMatchObject({ status: 'published', generation: 0 });
    expect(w.pds.records.size).toBe(1);
  });

  it('a rate limit with Retry-After is waited out, then posted once', async () => {
    const w = await setup();
    w.pds.fail('com.atproto.repo.createRecord', { status: 429, body: { error: 'RateLimitExceeded' }, headers: { 'retry-after': '120' } });
    await w.add('t1', 'Waiver wire');
    await w.advance(6 * MIN);
    expect((await w.store.getTarget('t1'))?.status).toBe('scheduled');
    await w.advance(5 * MIN);
    expect((await w.store.getTarget('t1'))?.status).toBe('published');
    expect(w.pds.records.size).toBe(1);
  });
});
