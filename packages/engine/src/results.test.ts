// The results run against the connectors' doc-shaped fakes and an in-memory store. No network.
import { BlueskyConnector, FakeInstagram, FakePds, FakeThreads, InstagramConnector, ThreadsConnector, type Connector, type MetricValue, type Platform } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { readResults, usableNumbers, type DueRead, type ResultsStore, type SavedNumber } from './results';

const NOW = Date.UTC(2026, 11, 2, 15, 0);

class MemoryResults implements ResultsStore {
  saved: { targetId: string; label: string; numbers: SavedNumber[] }[] = [];
  marks: { targetId: string; outcome: string; code?: string; retry?: number }[] = [];
  constructor(public queue: DueRead[]) {}
  async due(limit: number) { return this.queue.slice(0, limit); }
  async record(targetId: string, label: string, numbers: SavedNumber[]) { this.saved.push({ targetId, label, numbers }); }
  async mark(targetId: string, outcome: 'read' | 'nothing' | 'failed', code?: string, retry?: number) {
    this.marks.push({ targetId, outcome, ...(code ? { code } : {}), ...(retry !== undefined ? { retry } : {}) });
  }
}

const igSetup = () => {
  const api = new FakeInstagram(undefined, undefined, () => NOW);
  const conn = new InstagramConnector({ sessions: async () => ({ userId: api.userId, accessToken: api.token }), fetch: api.fetch, now: () => NOW, sleep: async () => {} });
  return { api, conn };
};
const publishIg = async (conn: InstagramConnector) => {
  const r = await conn.publish({ accountId: 'ig', accessToken: async () => '' }, {
    targetId: 't', accountId: 'ig', postType: 'feed_image', caption: 'Hi', overrides: {}, disclosure: {}, scheduledAt: new Date(NOW).toISOString(),
    media: [{ assetId: 'a', specKey: 'original', url: 'https://storage.example.test/a.jpg', mime: 'image/jpeg', width: 1080, height: 1350, bytes: 1000 }],
  });
  if (!r.ok) throw new Error('publish failed');
  return r.platformPostId;
};

describe('usableNumbers', () => {
  it('keeps whole counts of known measures with their field, and drops the rest', () => {
    const v: MetricValue[] = [
      { metric: 'likes', value: 3, sourceField: 'likeCount' },
      { metric: 'views', value: null, sourceField: 'views' },
      { metric: 'shares', value: 1.5, sourceField: 'x' },
      { metric: 'followers', value: 9, sourceField: 'followersCount' },
      { metric: 'saves', value: -1, sourceField: 'bookmarkCount' },
      { metric: 'comments', value: 0, sourceField: '' },
      { metric: 'likes', value: 99, sourceField: 'again' },
    ];
    expect(usableNumbers(v)).toEqual([{ metric: 'likes', value: 3, field: 'likeCount' }]);
  });
});

describe('readResults', () => {
  it('saves what the platform gave under its label, and notes posts it gave nothing for', async () => {
    const { api, conn } = igSetup();
    const a = await publishIg(conn);
    const b = await publishIg(conn);
    api.insights.numbers.set(a, { likes: 5, reach: 50 });
    const store = new MemoryResults([
      { targetId: 'ta', accountId: 'ig', platform: 'instagram', platformPostId: a },
      { targetId: 'tb', accountId: 'ig', platform: 'instagram', platformPostId: b },
    ]);
    const before = api.calls.length;
    const sum = await readResults({ store, connector: () => conn, now: () => NOW });
    expect(sum).toEqual({ read: 1, nothing: 1, failed: 0, waiting: 0, leftForLater: 0 });
    expect(store.saved).toEqual([{ targetId: 'ta', label: 'Instagram', numbers: [{ metric: 'reach', value: 50, field: 'reach' }, { metric: 'likes', value: 5, field: 'likes' }] }]);
    expect(store.marks).toEqual([{ targetId: 'ta', outcome: 'read' }, { targetId: 'tb', outcome: 'nothing' }]);
    // Reads only.
    expect(api.calls.slice(before).every((c) => c.step === 'insights')).toBe(true);
  });

  it('makes an account wait when its platform says to slow down, and moves on to the next account', async () => {
    const { api, conn } = igSetup();
    const a = await publishIg(conn);
    api.fail('insights', { status: 400, body: { error: { message: 'Application request limit reached', type: 'OAuthException', code: 4 } } });
    const pds = new FakePds();
    const bsky = new BlueskyConnector({ sessions: async () => { throw new Error('not used'); }, fetch: pds.fetch });
    const store = new MemoryResults([
      { targetId: 'ta', accountId: 'ig', platform: 'instagram', platformPostId: a },
      { targetId: 'tb', accountId: 'bs', platform: 'bluesky', platformPostId: 'at://did:plc:nobody/app.bsky.feed.post/3l000000000000' },
    ]);
    const sum = await readResults({ store, connector: (p: Platform): Connector => (p === 'instagram' ? conn : bsky), now: () => NOW });
    expect(sum).toMatchObject({ waiting: 1, nothing: 1 });
    expect(store.marks).toEqual([{ targetId: 'ta', outcome: 'failed', code: 'instagram.rate_limited', retry: 3600 }, { targetId: 'tb', outcome: 'nothing' }]);
  });

  it('counts a missing permission as this read, so the next scheduled read tries again', async () => {
    const api = new FakeThreads(undefined, undefined, () => NOW);
    const conn = new ThreadsConnector({ sessions: async () => ({ userId: api.userId, accessToken: api.token }), fetch: api.fetch, now: () => NOW, sleep: async () => {} });
    api.insights.granted = false;
    const r = await conn.publish({ accountId: 'th', accessToken: async () => '' }, {
      targetId: 't', accountId: 'th', postType: 'text', caption: 'Hi', overrides: {}, disclosure: {}, scheduledAt: new Date(NOW).toISOString(), media: [],
    });
    if (!r.ok) throw new Error('publish failed');
    const store = new MemoryResults([{ targetId: 't1', accountId: 'th', platform: 'threads', platformPostId: r.platformPostId }]);
    const sum = await readResults({ store, connector: () => conn, now: () => NOW });
    expect(sum.failed).toBe(1);
    expect(store.marks).toEqual([{ targetId: 't1', outcome: 'failed', code: 'threads.permission_missing' }]);
    expect(store.saved).toEqual([]);
  });

  it('keeps the numbers already read when a limit is hit on a later batch of the same account', async () => {
    let calls = 0;
    const conn = {
      fetchPostMetrics: async (_c: unknown, ids: string[]) => {
        if (++calls === 2) throw new Error('limit');
        return Object.fromEntries(ids.map((id) => [id, [{ metric: 'likes', value: 1, sourceField: 'likeCount' }]]));
      },
      classifyError: () => ({ class: 'retryable', code: 'bluesky.rate_limited', retryAfterMs: 120_000 }),
    } as unknown as Connector;
    const reads = Array.from({ length: 30 }, (_, i) => ({ targetId: `t${i}`, accountId: '1', platform: 'bluesky' as const, platformPostId: `p${i}` }));
    const store = new MemoryResults(reads);
    const sum = await readResults({ store, connector: () => conn, now: () => NOW });
    expect(sum).toEqual({ read: 25, nothing: 0, failed: 0, waiting: 5, leftForLater: 0 });
    expect(store.saved).toHaveLength(25);
    expect(store.marks.filter((m) => m.outcome === 'failed').every((m) => m.retry === 120)).toBe(true);
  });

  it('reads Meta posts one per call, so a limit on a later post keeps the earlier ones', async () => {
    const { api, conn } = igSetup();
    const a = await publishIg(conn);
    const b = await publishIg(conn);
    api.insights.numbers.set(a, { likes: 2 });
    api.fail('insights', { status: 200, body: { data: [{ name: 'likes', period: 'lifetime', values: [{ value: 2 }] }] } },
      { status: 400, body: { error: { message: 'Application request limit reached', type: 'OAuthException', code: 4 } } });
    const store = new MemoryResults([
      { targetId: 'ta', accountId: 'ig', platform: 'instagram', platformPostId: a },
      { targetId: 'tb', accountId: 'ig', platform: 'instagram', platformPostId: b },
    ]);
    const sum = await readResults({ store, connector: () => conn, now: () => NOW });
    expect(sum).toMatchObject({ read: 1, waiting: 1 });
    expect(store.saved.map((x) => x.targetId)).toEqual(['ta']);
  });

  it('stops starting accounts when its time is up', async () => {
    let t = NOW;
    const slow: Connector = { fetchPostMetrics: async () => { t += 200_000; return {}; }, classifyError: () => ({ class: 'retryable' }) } as unknown as Connector;
    const store = new MemoryResults([
      { targetId: 'a', accountId: '1', platform: 'bluesky', platformPostId: 'x' },
      { targetId: 'b', accountId: '2', platform: 'bluesky', platformPostId: 'y' },
    ]);
    const sum = await readResults({ store, connector: () => slow, now: () => t, budgetMs: 120_000 });
    expect(sum).toEqual({ read: 0, nothing: 1, failed: 0, waiting: 0, leftForLater: 1 });
  });
});
