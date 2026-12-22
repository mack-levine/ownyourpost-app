import { describe, expect, it } from 'vitest';
import { FOLLOW_UP_DELAYS, followUpWhyNot, isSendingOn, readFollowUp } from './follow-up-shared';

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe('follow-up form', () => {
  it('is off unless the box is ticked, even with words and a time filled in', () => {
    const errors: string[] = [];
    expect(readFollowUp(form({ follow_up_present: '1', follow_up_body: 'Link below', follow_up_delay: '15' }), errors)).toEqual({ enabled: false, body: 'Link below', delay: 15 });
    expect(errors).toEqual([]);
  });
  it('leaves the follow-up alone when the form has no follow-up part (editors, older forms)', () => {
    expect(readFollowUp(form({ follow_up_on: 'on', follow_up_body: 'x' }), [])).toBeNull();
  });
  it('offers nothing past 1 day, matching the database limit', () => {
    expect(Math.max(...FOLLOW_UP_DELAYS.map((d) => d.minutes))).toBe(1440);
    const errors: string[] = [];
    readFollowUp(form({ follow_up_present: '1', follow_up_on: 'on', follow_up_body: 'x', follow_up_delay: '10080' }), errors);
    expect(errors).toEqual(['Pick when the follow-up reply goes out.']);
  });
  it('counts the master switch as on only for exactly "on"', () => {
    expect([isSendingOn('on'), isSendingOn('ON'), isSendingOn('true'), isSendingOn(null), isSendingOn(undefined), isSendingOn('')]).toEqual([true, false, false, false, false, false]);
  });
  it('replies on Threads, X, Bluesky and Mastodon, but not Instagram or hand-posted accounts', () => {
    expect(['threads', 'x', 'bluesky', 'mastodon'].map((p) => followUpWhyNot(p, true))).toEqual([null, null, null, null]);
    expect(followUpWhyNot('instagram', true)).toMatch(/comments permission/);
    expect(followUpWhyNot('threads', false)).toMatch(/by hand/);
  });
});
