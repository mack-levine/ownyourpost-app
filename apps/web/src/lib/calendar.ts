// Sorts a business's posts into what the calendar shows: what needs someone now, the days ahead,
// the days behind, and drafts. Pure, so the grouping rules are testable without a database.

export interface CalendarPost {
  id: string;
  base_caption: string;
  status: string;
  scheduled_at: string | null;
  campaign?: string | null;
  post_targets: { id: string; status: string; scheduled_in_app?: string | null; by_hand_at?: string | null; overrides?: { caption?: string } | null; social_accounts: { platform: string; handle: string } | null }[];
  post_media?: { position: number }[];
}

export interface CalendarDay { key: string; label: string; posts: CalendarPost[] }

export interface CalendarGroups {
  needsYou: CalendarPost[];
  upcoming: CalendarDay[];   // today onward, soonest first
  earlier: CalendarDay[];    // before today, most recent first
  drafts: CalendarPost[];
  cancelledHidden: number;
}

/** True when a post belongs on the calendar: something here is live, or an account posts from its own app. */
export const onCalendar = (p: { status: string; post_targets: { status: string; scheduled_in_app?: string | null }[] }) =>
  p.status !== 'cancelled' || p.post_targets.some((t) => t.status === 'cancelled' && !!t.scheduled_in_app);

/** Target states where the next move is a person's, not the scheduler's. */
const NEEDS_SOMEONE = new Set(['awaiting_owner', 'failed', 'at_risk']);

/** YYYY-MM-DD for an instant, in the business's time zone. Sorts as text. */
export function dayKey(at: Date | string, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

export function dayLabel(at: Date | string, tz: string, now: Date): string {
  const key = dayKey(at, tz);
  if (key === dayKey(now, tz)) return 'Today';
  if (key === dayKey(new Date(now.getTime() + 86_400_000), tz)) return 'Tomorrow';
  if (key === dayKey(new Date(now.getTime() - 86_400_000), tz)) return 'Yesterday';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(at));
}

export function groupCalendar(
  posts: CalendarPost[], tz: string, now: Date, opts: { canApprove: boolean; showCancelled: boolean },
): CalendarGroups {
  const out: CalendarGroups = { needsYou: [], upcoming: [], earlier: [], drafts: [], cancelledHidden: 0 };
  const today = dayKey(now, tz);
  const days = new Map<string, CalendarDay>();

  for (const p of posts) {
    if (!onCalendar(p) && !opts.showCancelled) {
      out.cancelledHidden++;
      continue;
    }
    const live = p.post_targets.filter((t) => t.status !== 'cancelled');
    if (live.some((t) => NEEDS_SOMEONE.has(t.status) || (opts.canApprove && t.status === 'pending_approval'))) {
      out.needsYou.push(p);
      continue;
    }
    if (!p.scheduled_at) {
      out.drafts.push(p);
      continue;
    }
    const key = dayKey(p.scheduled_at, tz);
    const day = days.get(key) ?? { key, label: dayLabel(p.scheduled_at, tz, now), posts: [] };
    day.posts.push(p);
    days.set(key, day);
  }

  const byTime = (a: CalendarPost, b: CalendarPost) => (a.scheduled_at ?? '').localeCompare(b.scheduled_at ?? '');
  out.needsYou.sort(byTime);
  for (const day of [...days.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    day.posts.sort(byTime);
    if (day.key >= today) out.upcoming.push(day);
    else out.earlier.unshift(day);
  }
  return out;
}

/** The date and time a post is set for, as the composer's date and time inputs want them. */
export function inputsFor(iso: string, tz: string): { date: string; time: string } {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  return { date: dayKey(iso, tz), time };
}

/** The next full hour in the business's time zone: the composer's starting time. */
export function nextHour(now: Date, tz: string): { date: string; time: string } {
  const top = new Date(Math.ceil((now.getTime() + 60_000) / 3_600_000) * 3_600_000);
  return inputsFor(top.toISOString(), tz);
}

// ---------- Calendar days as plain dates ----------
// A day on the grid is a YYYY-MM-DD string. Arithmetic on it uses UTC, so it never drifts with a time zone
// or a daylight-saving change; posts are placed on days with dayKey() in the business's zone.

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const utc = (key: string) => {
  const m = DAY_KEY.exec(key);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) : NaN;
};
const keyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** True for a real calendar day written YYYY-MM-DD. */
export const isDayKey = (v: unknown): v is string => typeof v === 'string' && DAY_KEY.test(v) && keyOf(utc(v)) === v;

export const addDays = (key: string, n: number) => keyOf(utc(key) + n * 86_400_000);

/** The Sunday on or before this day. */
export const startOfWeek = (key: string) => addDays(key, -new Date(utc(key)).getUTCDay());

export const weekDays = (key: string) => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(key), i));

/** Every day shown on a month grid: whole weeks, from the Sunday before the 1st to the Saturday after the last day. */
export function monthDays(key: string): string[] {
  const first = `${key.slice(0, 8)}01`;
  const d = new Date(utc(first));
  const last = keyOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  const end = addDays(startOfWeek(last), 6);
  const out: string[] = [];
  for (let day = startOfWeek(first); day <= end; day = addDays(day, 1)) out.push(day);
  return out;
}

/** The same day number in the month before or after, clamped to that month's length. */
export function addMonths(key: string, n: number): string {
  const d = new Date(utc(key));
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return keyOf(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d.getUTCDate(), lastDay)));
}

export const monthTitle = (key: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(utc(key)));

export const dayTitle = (key: string, opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric' }) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(new Date(utc(key)));

/** One color for a whole post, from the states of its accounts: the most urgent one wins. */
export function postTone(statuses: string[]): 'red' | 'amber' | 'green' | 'blue' | 'grey' {
  const live = statuses.filter((s) => s !== 'cancelled');
  if (live.includes('failed')) return 'red';
  if (live.some((s) => ['awaiting_owner', 'at_risk', 'publishing', 'outcome_unknown', 'platform_processing'].includes(s))) return 'amber';
  if (live.length > 0 && live.every((s) => s === 'published')) return 'green';
  if (live.some((s) => s === 'scheduled' || s === 'published')) return 'blue';
  return 'grey';
}

/**
 * The calendar pill's color. A post whose only planned accounts post from their own apps gets its own
 * 'inapp' style, so it reads as planned but not Own Your Post's to send.
 */
export function pillTone(targets: { status: string; scheduled_in_app?: string | null }[]): ReturnType<typeof postTone> | 'inapp' {
  const live = targets.filter((t) => t.status !== 'cancelled');
  if (live.length === 0 && targets.some((t) => !!t.scheduled_in_app)) return 'inapp';
  return postTone(targets.map((t) => t.status));
}

export interface CalendarFilter { platform?: string; status?: string; label?: string; q?: string }

/** The calendar's filters: a platform, a state group, a campaign label and words in the caption. */
export function matchesFilter(
  p: { base_caption: string; campaign?: string | null; post_targets: { status: string; social_accounts: { platform: string } | null }[] },
  f: CalendarFilter,
): boolean {
  const live = p.post_targets.filter((t) => t.status !== 'cancelled');
  if (f.platform && !p.post_targets.some((t) => t.social_accounts?.platform === f.platform)) return false;
  if (f.label && (p.campaign ?? '') !== f.label) return false;
  if (f.q && !p.base_caption.toLowerCase().includes(f.q.toLowerCase())) return false;
  switch (f.status) {
    case 'scheduled': return live.some((t) => ['scheduled', 'approved', 'pending_approval'].includes(t.status))
      || p.post_targets.some((t) => t.status === 'cancelled' && !!(t as { scheduled_in_app?: string | null }).scheduled_in_app);
    case 'needs': return live.some((t) => ['awaiting_owner', 'failed', 'at_risk', 'pending_approval'].includes(t.status));
    case 'posted': return live.some((t) => t.status === 'published');
    case 'draft': return live.length > 0 && live.every((t) => t.status === 'draft');
    default: return true;
  }
}
