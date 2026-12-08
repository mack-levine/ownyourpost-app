import { describe, expect, it } from 'vitest';
import { addMonths, choiceOf, describeRepeat, nextDates, pausedReason, readRepeat } from './repeat';

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe('readRepeat', () => {
  it('reads each choice and end', () => {
    const errors: string[] = [];
    expect(readRepeat(form({ repeat: 'none' }), '2027-01-05', errors)).toBeNull();
    expect(readRepeat(form({ repeat: 'weekly', repeat_end: 'count', repeat_count: '6' }), '2027-01-05', errors))
      .toEqual({ frequency: 'weekly', every: 1, until: null, count: 6 });
    expect(readRepeat(form({ repeat: 'days', repeat_every: '3', repeat_end: 'until', repeat_until: '2027-02-01' }), '2027-01-05', errors))
      .toEqual({ frequency: 'daily', every: 3, until: '2027-02-01', count: null });
    expect(errors).toEqual([]);
  });

  it('explains what to fix', () => {
    const check = (fields: Record<string, string>, first: string | null) => {
      const errors: string[] = [];
      expect(readRepeat(form(fields), first, errors)).toBeNull();
      return errors[0];
    };
    expect(check({ repeat: 'daily', repeat_count: '3' }, null)).toMatch(/draft has no time/);
    expect(check({ repeat: 'days', repeat_every: '1', repeat_count: '3' }, '2027-01-05')).toMatch(/from 2 to 90/);
    expect(check({ repeat: 'daily', repeat_count: '1' }, '2027-01-05')).toMatch(/from 2 to 366/);
    expect(check({ repeat: 'daily', repeat_end: 'until', repeat_until: '2027-01-05' }, '2027-01-05')).toMatch(/after the first/);
    expect(check({ repeat: 'daily', repeat_end: 'until', repeat_until: '2030-01-01' }, '2027-01-05')).toMatch(/two years/);
  });
});

describe('dates and words', () => {
  it('months count from the first post, like the database', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2027-01-31', 2)).toBe('2027-03-31');
    expect(addMonths('2027-11-30', 3)).toBe('2028-02-29');
  });

  it('lists the next repeats up to the end of the rule', () => {
    expect(nextDates('2027-01-05', { frequency: 'weekly', every: 1, until: null, count: 3 }, 5)).toEqual(['2027-01-12', '2027-01-19']);
    expect(nextDates('2027-01-05', { frequency: 'daily', every: 2, until: '2027-01-10', count: null }, 5)).toEqual(['2027-01-07', '2027-01-09']);
  });

  it('says the rule plainly', () => {
    expect(describeRepeat({ frequency: 'weekly', every: 1, until: null, count: 6 })).toBe('Every week, 6 posts in all');
    expect(describeRepeat({ frequency: 'daily', every: 3, until: '2027-03-05', count: null })).toBe('Every 3 days, until Fri, Mar 5, 2027');
    expect(choiceOf({ frequency: 'daily', every: 3, until: null, count: 4 })).toBe('days');
    expect(pausedReason('unknown_account')).toBe('an account on it was removed');
    expect(pausedReason('something else')).toBe('a repeat could not be made');
  });
});
