// The engine with no job service: one run sweeps, waits in-process for a post due soon, and posts it once.
import { appPasswordSession, BlueskyConnector, FAKE_PDS, FakePds, loginWithAppPassword } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { PublishEngine } from './engine';
import { InlineQueue, runInline } from './inline';
import { MemoryStore } from './memory-store';
import { newTarget } from './target';

const T0 = Date.UTC(2026, 10, 10, 17, 0);
const MIN = 60_000;

async function setup() {
  let now = T0;
  const pds = new FakePds();
  const session = appPasswordSession(await loginWithAppPassword('zip', 'app-pass-test', { service: FAKE_PDS, fetch: pds.fetch }), { fetch: pds.fetch });
  const conn = new BlueskyConnector({ sessions: async () => session, fetch: pds.fetch, now: () => now });
  const store = new MemoryStore(() => now);
  await store.seedAccount({ id: 'bsky', workspaceId: 'ws', workspaceName: 'Pine Hill', platform: 'bluesky', handle: 'zip', status: 'active', tokenExpiresAt: null, publishMode: 'auto' });
  await store.seedAccount({ id: 'x', workspaceId: 'ws', workspaceName: 'Pine Hill', platform: 'x', handle: 'zip', status: 'active', tokenExpiresAt: null, publishMode: 'assisted' });
  const naps: number[] = [];
  // One run, as /api/publish makes it: a fresh engine and queue each time, state only in the store.
  const run = (budgetMs = 230_000) => {
    const queue = new InlineQueue();
    const engine = new PublishEngine({
      store, queue, connector: (p) => { if (p === 'bluesky') return conn; throw new Error(`no ${p} connector`); },
      credentials: (a) => ({ accountId: a.id, accessToken: async () => '' }),
      notifier: { send: async () => false }, rng: () => 0.5, newToken: () => `tok${Math.random()}`,
    });
    return runInline(engine, queue, {
      now: async () => now, budgetMs, maxNapMs: 30_000,
      sleep: async (ms) => { naps.push(ms); now += ms; },
    });
  };
  const add = (id: string, accountId: string, inMs: number, caption = `post ${id}`) =>
    store.seedTarget(newTarget({ id, postId: `p-${id}`, workspaceId: 'ws', accountId, caption, postType: 'text', scheduledAt: T0 + inMs }));
  return { pds, store, run, add, naps, clock: { get: () => now, set: (v: number) => { now = v; } } };
}

describe('runInline', () => {
  it('waits for a post due in 90 seconds and posts it on time, once', async () => {
    const w = await setup();
    await w.add('t1', 'bsky', 90_000);
    const r = await w.run();
    expect(await w.store.getTarget('t1')).toMatchObject({ status: 'published', confirmation: 'read_back' });
    expect(w.pds.records.size).toBe(1);
    expect(r.outcomes).toEqual(['done']);
    expect(w.naps.reduce((a, b) => a + b, 0)).toBe(90_000);
    expect(Math.max(...w.naps)).toBeLessThanOrEqual(30_000);
    expect(w.clock.get()).toBe(T0 + 90_000);

    // The next wake finds nothing to do and posts nothing more.
    expect((await w.run()).outcomes).toEqual([]);
    expect(w.pds.records.size).toBe(1);
  });

  it('posts an overdue post straight away', async () => {
    const w = await setup();
    await w.add('t1', 'bsky', -45_000);
    await w.run();
    expect((await w.store.getTarget('t1'))?.status).toBe('published');
    expect(w.naps).toEqual([]);
  });

  it('only checks a post 20 minutes out, and leaves posting to a later wake', async () => {
    const w = await setup();
    await w.add('t1', 'bsky', 20 * MIN);
    const r = await w.run();
    expect(r).toMatchObject({ sweeps: 1, outcomes: [], leftForNextWake: 0 });
    expect(await w.store.getTarget('t1')).toMatchObject({ status: 'scheduled', preflightAt: T0 });
    expect(w.pds.records.size).toBe(0);
  });

  it('a run that dies mid-wait loses nothing: the next wake posts it', async () => {
    const w = await setup();
    await w.add('t1', 'bsky', 100_000);
    const first = await w.run(60_000);           // budget ends before the post is due, as if the process stopped
    expect(first).toMatchObject({ outcomes: [], leftForNextWake: 1 });
    expect((await w.store.getTarget('t1'))?.status).toBe('scheduled');
    w.clock.set(T0 + 100_000 + 25_000);         // overdue by more than the 20-second grace
    await w.run();
    expect((await w.store.getTarget('t1'))?.status).toBe('published');
    expect(w.pds.records.size).toBe(1);
  });

  it('hands a hand-posted account to its owner and posts the Bluesky copy five minutes later', async () => {
    const w = await setup();
    await w.add('x1', 'x', 60_000, 'Grown-up mail = mostly garbage lol');
    await w.add('b1', 'bsky', 60_000 + 5 * MIN, 'Grown-up mail = mostly garbage lol');
    await w.run();
    expect((await w.store.getTarget('x1'))?.status).toBe('awaiting_owner');
    expect((await w.store.getTarget('b1'))?.status).toBe('scheduled');
    expect(w.pds.records.size).toBe(0);
    w.clock.set(T0 + 60_000 + 3 * MIN + 30_000);   // a later wake, 90 seconds before the Bluesky copy
    await w.run();
    expect(await w.store.getTarget('b1')).toMatchObject({ status: 'published' });
    expect((await w.store.getTarget('x1'))?.status).toBe('awaiting_owner');
    expect([...w.pds.records.values()].map((r) => r.value.text)).toEqual(['Grown-up mail = mostly garbage lol']);
  });

  it('starts no job once the time budget is spent, and the next wake posts it', async () => {
    const w = await setup();
    await w.add('t1', 'bsky', -30_000);
    const r = await w.run(-1);
    expect(r).toMatchObject({ outcomes: [], leftForNextWake: 1 });
    expect((await w.store.getTarget('t1'))?.status).toBe('scheduled');
    expect(w.pds.records.size).toBe(0);
    await w.run();
    expect((await w.store.getTarget('t1'))?.status).toBe('published');
    expect(w.pds.records.size).toBe(1);
  });

  it('a Bluesky failure that needs the owner ends as a failed post, not a silent one', async () => {
    const w = await setup();
    w.pds.fail('com.atproto.repo.createRecord', { status: 400, body: { error: 'InvalidRequest', message: 'bad record' } });
    await w.add('t1', 'bsky', -1000);
    await w.run();
    const t = await w.store.getTarget('t1');
    expect(t).toMatchObject({ status: 'failed', lastError: { code: 'bluesky.invalid_post' } });
    expect((await w.store.listOpenAlerts()).some((a) => a.targetId === 't1' && a.severity === 'red')).toBe(true);
  });
});
