import { describe, expect, it } from 'vitest';
import { feedText, feedWindow, toFeedPost, type FeedRow } from './feed';
import { targetLabel } from './status';

const NOW = new Date('2026-11-12T15:00:00Z');
const DAY = 86_400_000;
const row = (over: Partial<FeedRow> = {}): FeedRow => ({
  business: "Pine Hill Pottery", platform: 'x', handle: 'pinehillpottery', publish_mode: 'assisted', status: 'scheduled',
  post_id: 'p1', scheduled_at: '2026-11-12T17:00:00Z', scheduled_tz: 'America/New_York', published_at: null, permalink: null,
  caption: 'Tomorrow is MAIL day!', photos: 0, last_error_message: null, ...over,
});

describe('feedWindow', () => {
  it('defaults to two days back and fourteen ahead', () => {
    const w = feedWindow(new URLSearchParams(), NOW)!;
    expect(NOW.getTime() - w.from.getTime()).toBe(2 * DAY);
    expect(w.to.getTime() - NOW.getTime()).toBe(14 * DAY);
  });

  it('takes whole days within the limits and refuses anything else', () => {
    expect(feedWindow(new URLSearchParams('days=60&past=14'), NOW)).not.toBeNull();
    for (const q of ['days=61', 'past=15', 'days=-1', 'days=1.5', 'days=abc', 'days=0&past=0']) {
      expect(feedWindow(new URLSearchParams(q), NOW)).toBeNull();
    }
  });
});

describe('toFeedPost', () => {
  it('uses owner words for the state, the platform name and who posts it', () => {
    expect(toFeedPost(row())).toMatchObject({
      platform: 'X', account: '@pinehillpottery', postedBy: 'by hand', status: 'Scheduled',
      when: 'Thu, Nov 12, 12:00 PM EST', problem: null,
    });
    expect(toFeedPost(row({ platform: 'bluesky', handle: 'pinehillpottery.bsky.social', publish_mode: 'auto', status: 'awaiting_owner' })))
      .toMatchObject({ platform: 'Bluesky', account: 'pinehillpottery.bsky.social', postedBy: 'SentStamp', status: 'Your turn to post' });
  });

  it('says "You post it" for a scheduled post the owner chose to post themselves, time kept', () => {
    const handed = row({ platform: 'bluesky', publish_mode: 'auto', by_hand_at: '2026-11-12T14:00:00Z' });
    expect(toFeedPost(handed)).toMatchObject({ postedBy: 'by hand', status: 'You post it', when: 'Thu, Nov 12, 12:00 PM EST' });
    expect(toFeedPost({ ...handed, status: 'awaiting_owner' }).status).toBe('Your turn to post');
    expect(targetLabel({ status: 'scheduled', by_hand_at: '2026-11-12T14:00:00Z' })).toEqual({ text: 'You post it', tone: 'blue' });
    expect(targetLabel({ status: 'scheduled', by_hand_at: null }).text).toBe('Scheduled');
    expect(targetLabel({ status: 'published', by_hand_at: '2026-11-12T14:00:00Z' }).text).toBe('Posted');
  });

  it('says when a post has no time, and shows a problem only on a post that did not go out', () => {
    expect(toFeedPost(row({ scheduled_at: null, status: 'draft' })).when).toBe('no time yet');
    expect(toFeedPost(row({ status: 'scheduled_in_app', scheduled_in_app: 'TikTok Studio' })))
      .toMatchObject({ status: 'Scheduled in TikTok Studio', postedBy: 'from TikTok Studio' });
    expect(toFeedPost(row({ status: 'failed', last_error_message: 'Sign in again.' })).problem).toBe('Sign in again.');
    expect(toFeedPost(row({ status: 'scheduled', last_error_message: 'old' })).problem).toBeNull();
  });
});

describe('feedText', () => {
  it('puts one post per block, captions on one line', () => {
    const text = feedText([toFeedPost(row({ caption: 'Line one\n\nLine two', photos: 1, permalink: 'https://x.com/z/1' }))], NOW, new Date(NOW.getTime() + DAY));
    expect(text).toContain("Thu, Nov 12, 12:00 PM EST | Pine Hill Pottery | X @pinehillpottery | Scheduled | posted by hand | 1 photo");
    expect(text).toContain('  Line one / Line two');
    expect(text).toContain('  Live: https://x.com/z/1');
    expect(text.startsWith('Own Your Post schedule,')).toBe(true);
    expect(text).not.toContain('Cut short');
    expect(feedText([], NOW, NOW, true)).toContain('Cut short at 500 posts');
  });
});
