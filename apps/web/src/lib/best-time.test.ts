import { describe, expect, it } from 'vitest';
import { bestTimes, hourText } from './best-time';
import type { Latest, SentTarget } from './results';

const sent = (id: string, platform: string, at: string): SentTarget => ({
  id, platform, published_at: at, scheduled_at: null, permalink: null, confirmation: 'read_back', hand: false, campaign: null,
});
const latest = (likes: number): Latest => ({ values: { likes }, at: '2026-12-14T00:00:00Z', source: 'Bluesky', fields: {}, times: {} });

describe('best time to post', () => {
  it('finds the day and hour whose posts averaged the most reactions, in the business’s time zone', () => {
    // New York times: Tue 2 PM twice (10 and 14 likes), Mon 9 AM twice (2 and 4), Wed 2 PM once (100: too few alone).
    const posts = [
      sent('a', 'bluesky', '2026-12-08T19:00:00Z'), sent('b', 'bluesky', '2026-12-01T19:30:00Z'),
      sent('c', 'bluesky', '2026-12-07T14:00:00Z'), sent('d', 'bluesky', '2026-11-30T14:10:00Z'),
      sent('e', 'bluesky', '2026-12-09T19:00:00Z'),
    ];
    const results = new Map([['a', latest(10)], ['b', latest(14)], ['c', latest(2)], ['d', latest(4)], ['e', latest(100)]]);
    const [b] = bestTimes(posts, results, 'America/New_York');
    expect(b).toMatchObject({ platform: 'bluesky', posts: 5, day: { at: 2, posts: 2, average: 12 }, hour: { at: 14, posts: 3 } });
    expect(b!.hour!.average).toBeCloseTo(124 / 3);
    expect(hourText(14)).toBe('2 PM');
    expect(hourText(0)).toBe('12 AM');
  });

  it('suggests nothing with fewer than 5 posts that have reaction counts', () => {
    const posts = [sent('a', 'x', '2026-12-08T19:00:00Z'), sent('b', 'x', '2026-12-08T19:00:00Z'), sent('c', 'x', '2026-12-08T19:00:00Z'), sent('d', 'x', '2026-12-08T19:00:00Z'), sent('e', 'x', '2026-12-08T19:00:00Z')];
    const results = new Map([['a', latest(1)], ['b', latest(1)], ['c', latest(1)], ['d', latest(1)],
      ['e', { values: { views: 900 }, at: '', source: '', fields: {}, times: {} } as Latest]]);
    expect(bestTimes(posts, results, 'UTC')).toEqual([]);
  });
});
