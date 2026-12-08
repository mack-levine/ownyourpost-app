// Repeating posts (migration 0040): reading the repeat fields from a form, saying the rule in words, and the
// dates the next repeats fall on. Used by the composer, the post page and their server actions, so it holds
// no server-only code. The database (set_post_repeat) checks the same limits again.

export type Frequency = 'daily' | 'weekly' | 'monthly';
export interface RepeatRule { frequency: Frequency; every: number; until: string | null; count: number | null }

/** The repeat menu. "days" is every N days. */
export type RepeatChoice = 'none' | 'daily' | 'weekly' | 'monthly' | 'days';
export const REPEAT_CHOICES: { value: RepeatChoice; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
  { value: 'days', label: 'Every few days' },
];

export const MAX_COUNT = 366;
export const MAX_DAYS_APART = 90;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The menu choice that shows a rule. */
export function choiceOf(rule: RepeatRule | null): RepeatChoice {
  if (!rule) return 'none';
  if (rule.frequency === 'daily' && rule.every > 1) return 'days';
  return rule.frequency;
}

/**
 * The rule the form asks for, or null for "Does not repeat". `firstDate` is the first post's day (YYYY-MM-DD,
 * in the business's time zone), or null when it has no time. Problems are added to `errors`.
 */
export function readRepeat(form: FormData, firstDate: string | null, errors: string[]): RepeatRule | null {
  const choice = String(form.get('repeat') ?? 'none') as RepeatChoice;
  if (choice === 'none' || !REPEAT_CHOICES.some((c) => c.value === choice)) return null;
  if (!firstDate) {
    errors.push('A draft has no time, so it can’t repeat. Schedule it, or pick “Does not repeat”.');
    return null;
  }
  let every = 1;
  if (choice === 'days') {
    every = Number(String(form.get('repeat_every') ?? '').trim());
    if (!Number.isInteger(every) || every < 2 || every > MAX_DAYS_APART) {
      errors.push(`For “Every few days”, pick a number of days from 2 to ${MAX_DAYS_APART}.`);
      return null;
    }
  }
  const frequency: Frequency = choice === 'days' ? 'daily' : choice;
  if (String(form.get('repeat_end') ?? 'count') === 'until') {
    const until = String(form.get('repeat_until') ?? '');
    if (!DATE.test(until)) {
      errors.push('Pick the last day it repeats.');
      return null;
    }
    if (until <= firstDate) {
      errors.push('The last day it repeats must be after the first post’s day.');
      return null;
    }
    if (until > addDays(firstDate, 731)) {
      errors.push('A repeat can run for up to two years. Pick an earlier last day.');
      return null;
    }
    return { frequency, every, until, count: null };
  }
  const count = Number(String(form.get('repeat_count') ?? '').trim());
  if (!Number.isInteger(count) || count < 2 || count > MAX_COUNT) {
    errors.push(`Pick how many posts in all, from 2 to ${MAX_COUNT}.`);
    return null;
  }
  return { frequency, every, until: null, count };
}

/** The rule as the database takes it. */
export const ruleJson = (r: RepeatRule) => ({ frequency: r.frequency, every: r.every, until: r.until, count: r.count });

const UNIT: Record<Frequency, [string, string]> = { daily: ['day', 'days'], weekly: ['week', 'weeks'], monthly: ['month', 'months'] };

/** A short day, like "Tue, Mar 9, 2027", for a YYYY-MM-DD date. */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
    .format(new Date(`${date}T12:00:00Z`));
}

/** "Every week, 6 posts in all" or "Every 3 days, until Fri, Mar 5, 2027". */
export function describeRepeat(r: RepeatRule): string {
  const [one, many] = UNIT[r.frequency];
  const how = r.every === 1 ? `Every ${one}` : `Every ${r.every} ${many}`;
  return r.until ? `${how}, until ${dayLabel(r.until)}` : `${how}, ${r.count} posts in all`;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The first day plus n months, on the same day of the month or the month's last day, as the database counts it. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const month = (m - 1) + n;
  const year = y + Math.floor(month / 12);
  const mm = ((month % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, mm + 1, 0)).getUTCDate();
  return `${year}-${String(mm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The day of repeat k (k = 1 is the first repeat after the first post). */
export function repeatDate(firstDate: string, r: Pick<RepeatRule, 'frequency' | 'every'>, k: number): string {
  if (r.frequency === 'monthly') return addMonths(firstDate, k * r.every);
  return addDays(firstDate, k * r.every * (r.frequency === 'weekly' ? 7 : 1));
}

/** The days of the next `n` repeats after the first post, stopping at the rule's end. */
export function nextDates(firstDate: string, r: RepeatRule, n: number): string[] {
  const out: string[] = [];
  for (let k = 1; out.length < n; k++) {
    if (r.count !== null && k >= r.count) break;
    const day = repeatDate(firstDate, r, k);
    if (r.until !== null && day > r.until) break;
    out.push(day);
  }
  return out;
}

// What a paused series' reason (create_post's error) means, in a sentence.
const PAUSED: [RegExp, string][] = [
  [/unknown_account/, 'an account on it was removed'],
  [/not_allowed/, 'the person who set it up can no longer write posts here'],
  [/platform_blocked/, 'this business no longer posts to one of its platforms'],
  [/unknown_photo/, 'one of its photos was removed'],
  [/child_consent_needed/, 'a photo needs the children’s consent box ticked'],
  [/has_blanks/, 'its words still have a blank to fill in'],
];
export const pausedReason = (raw: string | null) => PAUSED.find(([re]) => re.test(raw ?? ''))?.[1] ?? 'a repeat could not be made';
