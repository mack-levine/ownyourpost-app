import { engagement, hasReactions, type Latest, type SentTarget } from './results';

/** A platform needs this many posts with reaction counts before a time is suggested. */
export const MIN_POSTS = 5;
/** A day or an hour needs this many of those posts before it can be the best one. */
export const MIN_IN_SLOT = 2;

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface Slot { at: number; posts: number; average: number }
export interface BestTime { platform: string; posts: number; average: number; day: Slot | null; hour: Slot | null }

/**
 * Per platform, the weekday and the hour of day (in the business's time zone) whose posts averaged the most
 * reactions (likes, comments, shares and saves, as saved). Worked out from saved numbers only, never estimated;
 * platforms with too few posts get no suggestion.
 */
export function bestTimes(sent: SentTarget[], results: Map<string, Latest>, tz: string): BestTime[] {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', hour: '2-digit', hourCycle: 'h23' });
  const byPlatform = new Map<string, { day: number; hour: number; score: number }[]>();
  for (const s of sent) {
    const r = results.get(s.id);
    if (!r || !hasReactions(r.values)) continue;
    const parts = fmt.formatToParts(new Date(s.published_at));
    const day = WEEKDAYS.indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '');
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? -1);
    if (day < 0 || !(hour >= 0 && hour < 24)) continue;
    byPlatform.set(s.platform, [...(byPlatform.get(s.platform) ?? []), { day, hour, score: engagement(r.values) }]);
  }
  const out: BestTime[] = [];
  for (const [platform, rows] of byPlatform) {
    if (rows.length < MIN_POSTS) continue;
    const best = (key: (r: (typeof rows)[number]) => number): Slot | null => {
      const groups = new Map<number, number[]>();
      for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r.score]);
      let top: Slot | null = null;
      for (const [at, scores] of groups) {
        if (scores.length < MIN_IN_SLOT) continue;
        const average = scores.reduce((a, b) => a + b, 0) / scores.length;
        if (!top || average > top.average) top = { at, posts: scores.length, average };
      }
      return top;
    };
    out.push({ platform, posts: rows.length, average: rows.reduce((a, r) => a + r.score, 0) / rows.length, day: best((r) => r.day), hour: best((r) => r.hour) });
  }
  return out.sort((a, b) => b.posts - a.posts);
}

/** 14 -> "2 PM". */
export const hourText = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;
