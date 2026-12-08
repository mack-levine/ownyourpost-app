import { describe, expect, it } from 'vitest';
import { dayLabel, groupCalendar, inputsFor, nextHour, onCalendar, pillTone, type CalendarPost } from './calendar';

const TZ = 'America/New_York';
const NOW = new Date('2026-11-09T22:00:00Z'); // Mon Nov 9, 5:00 PM Eastern
const post = (id: string, at: string | null, ...targets: string[]): CalendarPost => ({
  id, base_caption: id, scheduled_at: at,
  status: targets.find((t) => t !== 'cancelled') ?? 'cancelled', // derived the way the database does it
  post_targets: targets.map((status, i) => ({ id: `${id}-${i}`, status, social_accounts: { platform: 'x', handle: 'zip' } })),
});
const ids = (ps: CalendarPost[]) => ps.map((p) => p.id);

describe('groupCalendar', () => {
  const posts = [
    post('tomorrow-noon', '2026-11-10T17:00:00Z', 'scheduled'),
    post('your-turn', '2026-11-09T13:00:00Z', 'awaiting_owner'),
    post('tonight', '2026-11-10T00:30:00Z', 'scheduled'),       // 7:30 PM Monday in New York, though Tuesday in UTC
    post('this-morning', '2026-11-09T14:00:00Z', 'published'),
    post('last-week', '2026-11-05T15:00:00Z', 'published'),
    post('saturday', '2026-11-07T15:00:00Z', 'published'),
    post('draft', null, 'draft'),
    post('gone', null, 'cancelled'),
    post('half-gone', '2026-11-12T15:00:00Z', 'cancelled', 'scheduled'),
    post('for-approval', '2026-11-11T15:00:00Z', 'pending_approval'),
    post('failed', '2026-11-08T15:00:00Z', 'failed'),
  ];

  it('puts posts that need someone first, then days ahead by local day, days behind newest first, and drafts', () => {
    const g = groupCalendar(posts, TZ, NOW, { canApprove: false, showCancelled: false });
    expect(ids(g.needsYou)).toEqual(['failed', 'your-turn']);
    expect(g.upcoming.map((d) => [d.label, ids(d.posts)])).toEqual([
      ['Today', ['this-morning', 'tonight']],
      ['Tomorrow', ['tomorrow-noon']],
      ['Wednesday, Nov 11', ['for-approval']],
      ['Thursday, Nov 12', ['half-gone']],
    ]);
    expect(g.earlier.map((d) => [d.label, ids(d.posts)])).toEqual([['Saturday, Nov 7', ['saturday']], ['Thursday, Nov 5', ['last-week']]]);
    expect(ids(g.drafts)).toEqual(['draft']);
    expect(g.cancelledHidden).toBe(1);
  });

  it('shows cancelled posts on request, and approvals to people who can approve', () => {
    const g = groupCalendar(posts, TZ, NOW, { canApprove: true, showCancelled: true });
    expect(ids(g.drafts)).toEqual(['draft', 'gone']);
    expect(g.cancelledHidden).toBe(0);
    expect(ids(g.needsYou)).toEqual(['failed', 'your-turn', 'for-approval']);
  });
});

describe('day and time helpers', () => {
  it('labels yesterday, and other days by name', () => {
    expect(dayLabel('2026-11-08T15:00:00Z', TZ, NOW)).toBe('Yesterday');
    expect(dayLabel('2026-11-20T15:00:00Z', TZ, NOW)).toBe('Friday, Nov 20');
  });

  it('gives date and time inputs in the business time zone, 24-hour', () => {
    expect(inputsFor('2026-11-13T00:30:00Z', TZ)).toEqual({ date: '2026-11-12', time: '19:30' });
    expect(inputsFor('2026-11-09T05:00:00Z', TZ)).toEqual({ date: '2026-11-09', time: '00:00' });
  });

  it('starts the composer at the next full hour', () => {
    expect(nextHour(NOW, TZ)).toEqual({ date: '2026-11-09', time: '18:00' });
    expect(nextHour(new Date('2026-11-10T04:59:30Z'), TZ)).toEqual({ date: '2026-11-10', time: '01:00' });
  });
});

describe('accounts scheduled in the platform app', () => {
  const inApp = { status: 'cancelled', scheduled_in_app: 'Instagram' };
  it('keeps a post on the calendar when an account posts from its own app', () => {
    expect(onCalendar({ status: 'cancelled', post_targets: [inApp] })).toBe(true);
    expect(onCalendar({ status: 'cancelled', post_targets: [{ status: 'cancelled', scheduled_in_app: null }] })).toBe(false);
  });
  it('gives an in-app-only post its own style, and a mixed post the live tone', () => {
    expect(pillTone([inApp])).toBe('inapp');
    expect(pillTone([inApp, { status: 'scheduled' }])).toBe('blue');
    expect(pillTone([{ status: 'cancelled' }])).toBe('grey');
  });
});
