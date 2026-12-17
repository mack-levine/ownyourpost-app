import { describe, expect, it } from 'vitest';
import { autoReadNote, csvCell, hasReactions, measureWords, delayText, engagement, latestResults, summarize, type ResultRead, type SentTarget, type Snapshot } from './results';

const snap = (target_id: string, metric: string, value: number | string | null, captured_at: string, source_field = 'entered by hand'): Snapshot =>
  ({ target_id, metric, value, captured_at, source_field });
const sent = (id: string, over: Partial<SentTarget> = {}): SentTarget => ({
  id, platform: 'x', published_at: '2026-11-10T15:10:00Z', scheduled_at: '2026-11-10T15:00:00Z', permalink: null, confirmation: 'owner_marked',
  hand: true, campaign: null, ...over,
});

describe('latestResults', () => {
  it('keeps the newest value of each measure, whatever order the rows come in', () => {
    const r = latestResults([
      snap('a', 'likes', 5, '2026-11-10T10:00:00Z'),
      snap('a', 'likes', 12, '2026-11-11T10:00:00Z', 'Bluesky'),
      snap('a', 'views', '300', '2026-11-10T10:00:00Z'),
      snap('a', 'likes', 9, '2026-11-10T18:00:00Z'),
      snap('b', 'shares', 2, '2026-11-09T10:00:00Z'),
    ]);
    expect(r.get('a')).toEqual({ values: { likes: 12, views: 300 }, at: '2026-11-11T10:00:00Z', source: 'Bluesky', fields: {}, times: { likes: '2026-11-11T10:00:00Z', views: '2026-11-10T10:00:00Z' } });
    expect(r.get('b')!.values).toEqual({ shares: 2 });
  });

  it('keeps the platform field behind each number read from a platform', () => {
    const r = latestResults([
      snap('a', 'shares', 5, '2026-12-02T10:00:00Z', 'Instagram: shares+reposts'),
      snap('a', 'reach', 610, '2026-12-02T10:00:00Z', 'Instagram: reach'),
      snap('a', 'likes', 3, '2026-12-01T10:00:00Z', 'Instagram: likes'),
      snap('a', 'likes', 4, '2026-12-02T11:00:00Z', 'entered by hand'),
    ]);
    expect(r.get('a')).toEqual({
      values: { shares: 5, reach: 610, likes: 4 }, at: '2026-12-02T11:00:00Z', source: 'entered by hand',
      fields: { shares: 'Instagram: shares+reposts', reach: 'Instagram: reach' },
      times: { shares: '2026-12-02T10:00:00Z', reach: '2026-12-02T10:00:00Z', likes: '2026-12-02T11:00:00Z' },
    });
  });

  it('ignores measures it does not know and empty values', () => {
    const r = latestResults([snap('a', 'followers', 10, '2026-11-10T10:00:00Z'), snap('a', 'likes', null, '2026-11-10T10:00:00Z'), snap('a', 'likes', 'lots', '2026-11-10T11:00:00Z')]);
    expect(r.size).toBe(0);
  });
});

describe('summarize', () => {
  it('never adds up reach across posts, since the same people are counted on each', () => {
    const results = latestResults([snap('a', 'reach', 100, '2026-11-11T00:00:00Z'), snap('b', 'reach', 80, '2026-11-11T00:00:00Z'), snap('b', 'likes', 2, '2026-11-11T00:00:00Z')]);
    const s = summarize([sent('a'), sent('b')], results);
    expect(s.totals).toEqual({ likes: 2 });
    expect(s.counted).toEqual({ likes: 1 });
    expect(s.withNumbers).toBe(2);
  });

  it('says how many posts each total covers', () => {
    const results = latestResults([snap('a', 'likes', 3, '2026-11-11T00:00:00Z'), snap('a', 'views', 90, '2026-11-11T00:00:00Z'), snap('b', 'likes', 1, '2026-11-11T00:00:00Z')]);
    const s = summarize([sent('a'), sent('b')], results);
    expect(s.totals).toEqual({ likes: 4, views: 90 });
    expect(s.counted).toEqual({ likes: 2, views: 1 });
    expect(s.withReactions).toBe(2);
    expect(summarize([sent('c')], latestResults([snap('c', 'views', 5, '2026-11-11T00:00:00Z')])).withReactions).toBe(0);
  });

  it('counts proof links, punctuality within 30 minutes and the typical wait', () => {
    const targets = [
      sent('a', { permalink: 'https://x.com/z/1' }),                                   // 10 min late
      sent('b', { published_at: '2026-11-10T17:00:00Z' }),                              // 2 h late
      sent('c', { published_at: '2026-11-10T15:00:20Z', permalink: 'https://x.com/z/3' }), // on the minute
      sent('d', { scheduled_at: null }),                                                // no time: not counted for punctuality
    ];
    const results = latestResults([snap('a', 'likes', 10, '2026-11-11T00:00:00Z'), snap('a', 'comments', 2, '2026-11-11T00:00:00Z'), snap('c', 'likes', 5, '2026-11-11T00:00:00Z')]);
    const s = summarize(targets, results);
    expect(s).toMatchObject({ sent: 4, withLink: 2, onTime: 2, timed: 3, medianDelayMin: 10, withNumbers: 2 });
    expect(s.totals).toEqual({ likes: 15, comments: 2 });
  });

  it('has no typical wait when nothing was timed, and never a negative one', () => {
    expect(summarize([sent('a', { scheduled_at: null })], new Map()).medianDelayMin).toBeNull();
    expect(summarize([sent('a', { published_at: '2026-11-10T14:00:00Z' })], new Map()).medianDelayMin).toBe(0);
  });
});

describe('small helpers', () => {
  it('adds up reactions', () => {
    expect(engagement({ likes: 3, comments: 1, shares: 2, saves: 4, views: 900, clicks: 7 })).toBe(10);
    expect(engagement({})).toBe(0);
  });

  it('puts a wait in words', () => {
    expect([0.4, 45, 200, 3000].map(delayText)).toEqual(['0 min', '45 min', '3 h', '2 days']);
  });

  it('quotes spreadsheet cells and defuses formulas', () => {
    expect(csvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe('"\'=SUM(A1)"');
    expect(csvCell('+1 555')).toBe('"\'+1 555"');
    expect(csvCell(42)).toBe('"42"');
    expect(csvCell(null)).toBe('');
  });
});

describe('hasReactions and measureWords', () => {
  it('ranks only posts with a reaction count, and labels Instagram reach as its estimate', () => {
    expect(hasReactions({ views: 10, reach: 5 })).toBe(false);
    expect(hasReactions({ likes: 0 })).toBe(true);
    const ig = latestResults([snap('a', 'reach', 10, '2026-12-02T00:00:00Z', 'Instagram: reach')]).get('a')!;
    const fb = latestResults([snap('a', 'reach', 10, '2026-12-02T00:00:00Z', 'Facebook: post_total_media_view_unique')]).get('a')!;
    expect(measureWords('reach', ig)).toBe('reach (Instagram’s estimate)');
    expect(measureWords('reach', fb)).toBe('reach');
    expect(measureWords('likes', ig)).toBe('likes');
  });
});

describe('autoReadNote', () => {
  const read = (over: Partial<ResultRead> = {}): ResultRead => ({ outcome: 'read', error_code: null, read_at: '2026-12-02T10:00:00Z', retry_at: null, ...over });
  it('says what is read and when for posts Own Your Post sent on the four platforms, and nothing for the rest', () => {
    expect(autoReadNote('instagram', true, undefined)).toContain('Own Your Post reads views, reach (Instagram’s own estimate), likes, comments, shares and saves from Instagram by itself');
    expect(autoReadNote('instagram', false, undefined)).toBeNull();
    expect(autoReadNote('tiktok', true, undefined)).toBeNull();
  });
  it('says X is read twice, what it costs, and when the credit ran out', () => {
    expect(autoReadNote('x', true, undefined)).toBe('Own Your Post reads views, likes, replies, reposts and bookmarks from X by itself, twice: 1 day and 7 days after the post went out. X charges half a cent for each read, from your X credit.');
    expect(autoReadNote('x', false, undefined)).toBeNull();
    expect(autoReadNote('x', true, read({ outcome: 'failed', error_code: 'x.out_of_credit' }))).toMatch(/credit or spending limit is used up/);
  });
  it('says plainly when the account must be connected again', () => {
    expect(autoReadNote('threads', true, read({ outcome: 'failed', error_code: 'threads.permission_missing' }))).toMatch(/Connect the account again/);
    expect(autoReadNote('facebook_page', true, read({ outcome: 'failed', error_code: 'facebook_page.token_expired' }))).toMatch(/^Facebook disconnected/);
    expect(autoReadNote('bluesky', true, read({ outcome: 'failed', error_code: 'bluesky.rate_limited', retry_at: '2026-12-02T11:00:00Z' }))).toMatch(/asked Own Your Post to wait/);
  });
});
