// The read-only schedule feed (migration 0016, docs/feed.md): turns feed_schedule's rows into what an
// outside helper reads, as JSON or as plain lines. Pure, so the wording and the window rules are testable.
import { PLATFORM_LABELS, type Platform } from '@sentstamp/connectors';
import { targetLabel } from './status';

/** One row as feed_schedule returns it. */
export interface FeedRow {
  business: string;
  platform: string;
  handle: string | null;
  publish_mode: string;
  status: string;
  post_id: string;
  scheduled_at: string | null;
  scheduled_tz: string | null;
  published_at: string | null;
  permalink: string | null;
  caption: string;
  photos: number;
  last_error_message: string | null;
  /** Set when the post was scheduled inside the platform's own app (migration 0025). */
  scheduled_in_app?: string | null;
  /** Set when the owner chose to post it themselves (migration 0053). */
  by_hand_at?: string | null;
}

export interface FeedPost {
  postId: string;
  business: string;
  platform: string;
  account: string;
  /** 'SentStamp' (the product's earlier name, kept so readers of this feed keep working) or 'by hand'. */
  postedBy: 'SentStamp' | 'by hand' | string;
  status: string;
  scheduledAt: string | null;
  when: string;
  postedAt: string | null;
  link: string | null;
  caption: string;
  photos: number;
  problem: string | null;
}

export const DEFAULT_DAYS_AHEAD = 14;
export const MAX_DAYS_AHEAD = 60;
export const DEFAULT_DAYS_BACK = 2;
export const MAX_DAYS_BACK = 14;
const DAY_MS = 86_400_000;

/** The window to read: `days` ahead and `past` days back from now, each a whole number within its limit. */
export function feedWindow(params: URLSearchParams, now: Date): { from: Date; to: Date } | null {
  const num = (name: string, dflt: number, max: number) => {
    const raw = params.get(name);
    if (raw === null || raw === '') return dflt;
    if (!/^\d{1,3}$/.test(raw)) return null;
    const n = Number(raw);
    return n <= max ? n : null;
  };
  const ahead = num('days', DEFAULT_DAYS_AHEAD, MAX_DAYS_AHEAD);
  const back = num('past', DEFAULT_DAYS_BACK, MAX_DAYS_BACK);
  if (ahead === null || back === null || ahead + back === 0) return null;
  return { from: new Date(now.getTime() - back * DAY_MS), to: new Date(now.getTime() + ahead * DAY_MS) };
}

function whenText(at: string | null, tz: string | null): string {
  if (!at) return 'no time yet';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz || 'America/New_York', weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(at));
}

export function toFeedPost(r: FeedRow): FeedPost {
  const platform = PLATFORM_LABELS[r.platform as Platform] ?? r.platform;
  return {
    postId: r.post_id,
    business: r.business,
    platform,
    account: r.handle ? (r.platform === 'bluesky' ? r.handle : `@${r.handle}`) : '(no handle)',
    postedBy: r.status === 'scheduled_in_app' ? `from ${r.scheduled_in_app ?? 'its own app'}` : r.publish_mode === 'auto' && !r.by_hand_at ? 'SentStamp' : 'by hand',
    status: r.status === 'scheduled_in_app' ? `Scheduled in ${r.scheduled_in_app ?? 'its own app'}` : targetLabel(r).text,
    scheduledAt: r.scheduled_at,
    when: whenText(r.scheduled_at, r.scheduled_tz),
    postedAt: r.published_at,
    link: r.permalink,
    caption: r.caption,
    photos: r.photos,
    problem: r.status === 'failed' || r.status === 'at_risk' ? r.last_error_message : null,
  };
}

/** Plain lines, one block per post, for helpers that read text better than JSON. */
export function feedText(posts: FeedPost[], from: Date, to: Date, truncated = false): string {
  const head = `Own Your Post schedule, ${from.toISOString()} to ${to.toISOString()}. ${posts.length} post${posts.length === 1 ? '' : 's'}. Read-only.`
    + (truncated ? ' Cut short at 500 posts, so some are missing: ask for fewer days, and tell the owner if it stays cut short.' : '');
  const blocks = posts.map((p) => [
    `${p.when} | ${p.business} | ${p.platform} ${p.account} | ${p.status} | posted ${p.postedBy}${p.photos ? ` | ${p.photos} photo${p.photos === 1 ? '' : 's'}` : ''}`,
    `  ${p.caption.replace(/\s*\n\s*/g, ' / ')}`,
    ...(p.link ? [`  Live: ${p.link}`] : []),
    ...(p.problem ? [`  Problem: ${p.problem}`] : []),
  ].join('\n'));
  return [head, '', ...blocks].join('\n') + '\n';
}
