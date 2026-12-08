import { describe, expect, it } from 'vitest';
import { addDays, addMonths, isDayKey, matchesFilter, monthDays, monthTitle, postTone, startOfWeek, weekDays } from './calendar';

describe('calendar days', () => {
  it('knows a real day from a made-up one', () => {
    expect(isDayKey('2026-11-12')).toBe(true);
    expect(isDayKey('2026-02-30')).toBe(false);
    expect(isDayKey('2026-1-2')).toBe(false);
    expect(isDayKey(undefined)).toBe(false);
  });

  it('adds days across months, years and the clock change', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02'); // the day US clocks go back: still one day
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('starts weeks on Sunday', () => {
    expect(startOfWeek('2026-11-12')).toBe('2026-11-08'); // a Thursday
    expect(startOfWeek('2026-11-08')).toBe('2026-11-08');
    expect(weekDays('2026-11-12')).toEqual(['2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14']);
  });

  it('lays a month out in whole weeks', () => {
    const nov = monthDays('2026-11-12');
    expect(nov[0]).toBe('2026-11-01');           // November 2026 starts on a Sunday
    expect(nov.at(-1)).toBe('2026-12-05');
    expect(nov.length % 7).toBe(0);
    const feb = monthDays('2026-02-10');
    expect(feb[0]).toBe('2026-02-01');
    expect(feb).toHaveLength(28);               // February 2026 fits four weeks exactly
    const aug = monthDays('2026-08-15');
    expect(aug[0]).toBe('2026-07-26');
    expect(aug).toHaveLength(42);
  });

  it('steps by month without running off the end of a short one', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-12', 1)).toBe('2026-12-12');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(monthTitle('2026-11-12')).toBe('November 2026');
  });
});

describe('postTone', () => {
  it('lets the most urgent account decide the color', () => {
    expect(postTone(['published', 'failed'])).toBe('red');
    expect(postTone(['published', 'awaiting_owner'])).toBe('amber');
    expect(postTone(['published', 'published'])).toBe('green');
    expect(postTone(['published', 'scheduled'])).toBe('blue');
    expect(postTone(['scheduled', 'cancelled'])).toBe('blue');
    expect(postTone(['draft'])).toBe('grey');
    expect(postTone(['cancelled'])).toBe('grey');
  });
});

describe('matchesFilter', () => {
  const post = (statuses: [string, string][], over: { base_caption?: string; campaign?: string | null } = {}) => ({
    base_caption: 'Mail day is Friday', campaign: 'Mail day' as string | null, ...over,
    post_targets: statuses.map(([platform, status]) => ({ status, social_accounts: { platform } })),
  });

  it('filters by platform, label and words', () => {
    const p = post([['x', 'scheduled'], ['bluesky', 'scheduled']]);
    expect(matchesFilter(p, {})).toBe(true);
    expect(matchesFilter(p, { platform: 'bluesky' })).toBe(true);
    expect(matchesFilter(p, { platform: 'tiktok' })).toBe(false);
    expect(matchesFilter(p, { label: 'Mail day' })).toBe(true);
    expect(matchesFilter(p, { label: 'Gift' })).toBe(false);
    expect(matchesFilter(p, { q: 'FRIDAY' })).toBe(true);
    expect(matchesFilter(p, { q: 'monday' })).toBe(false);
  });

  it('filters by what state the post is in', () => {
    expect(matchesFilter(post([['x', 'awaiting_owner']]), { status: 'needs' })).toBe(true);
    expect(matchesFilter(post([['x', 'scheduled']]), { status: 'needs' })).toBe(false);
    expect(matchesFilter(post([['x', 'published'], ['bluesky', 'cancelled']]), { status: 'posted' })).toBe(true);
    expect(matchesFilter(post([['x', 'draft']]), { status: 'draft' })).toBe(true);
    expect(matchesFilter(post([['x', 'draft'], ['bluesky', 'scheduled']]), { status: 'draft' })).toBe(false);
    expect(matchesFilter(post([['x', 'cancelled']]), { status: 'draft' })).toBe(false);
    expect(matchesFilter(post([['x', 'pending_approval']]), { status: 'scheduled' })).toBe(true);
  });
});
