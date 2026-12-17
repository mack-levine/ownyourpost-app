// Results for posts that went out: the latest saved number for each measure, and the sums the Results page shows.
// Pure, so the arithmetic is testable without a database.

export const RESULT_METRICS = ['likes', 'comments', 'shares', 'views', 'clicks', 'saves', 'reach'] as const;
export type ResultMetric = (typeof RESULT_METRICS)[number];
export const RESULT_LABELS: Record<ResultMetric, string> = {
  likes: 'Likes', comments: 'Comments', shares: 'Shares', views: 'Views', clicks: 'Clicks', saves: 'Saves', reach: 'Reach',
};
/**
 * Reach counts different people per post, so adding it up across posts would count the same person again and
 * again. It is shown on each post and never totalled.
 */
export const NOT_TOTALLED: ReadonlySet<ResultMetric> = new Set(['reach']);

export interface Snapshot { target_id: string; metric: string; value: number | string | null; captured_at: string; source_field: string }
/**
 * `source` is where the newest number came from, in words ("Instagram", "entered by hand"); `fields` names the
 * platform field behind each number Own Your Post read from a platform ("Instagram: shares+reposts").
 */
export interface Latest {
  values: Partial<Record<ResultMetric, number>>; at: string; source: string; fields: Partial<Record<ResultMetric, string>>;
  /** When each number shown was saved: measures can be read at different times. */
  times: Partial<Record<ResultMetric, string>>;
}

/** "Instagram: shares+reposts" -> label "Instagram", field "shares+reposts". Older rows ("Bluesky", "entered by hand") have no field. */
/** The words after a number: "reach", or "reach (Instagram’s estimate)" where Instagram says its reach is estimated. */
export function measureWords(m: ResultMetric, latest: Latest): string {
  const words = RESULT_LABELS[m].toLowerCase();
  return m === 'reach' && latest.fields.reach?.startsWith('Instagram: ') ? `${words} (Instagram’s estimate)` : words;
}

export function splitSource(sourceField: string): { label: string; field: string | null } {
  const at = sourceField.indexOf(': ');
  return at > 0 ? { label: sourceField.slice(0, at), field: sourceField.slice(at + 2) } : { label: sourceField, field: null };
}

const isMetric = (m: string): m is ResultMetric => (RESULT_METRICS as readonly string[]).includes(m);

/** For each post target, the newest saved value of every measure (numbers are saved again each time they are updated). */
export function latestResults(rows: Snapshot[]): Map<string, Latest> {
  const out = new Map<string, Latest>();
  const seen = new Map<string, string>(); // target + metric -> time of the value kept
  for (const r of rows) {
    if (!isMetric(r.metric) || r.value === null) continue;
    const value = Number(r.value);
    if (!Number.isFinite(value)) continue;
    const key = `${r.target_id} ${r.metric}`;
    if ((seen.get(key) ?? '') >= r.captured_at) continue;
    seen.set(key, r.captured_at);
    const src = splitSource(r.source_field);
    const cur = out.get(r.target_id) ?? { values: {}, at: r.captured_at, source: src.label, fields: {}, times: {} };
    cur.values[r.metric] = value;
    cur.times[r.metric] = r.captured_at;
    if (src.field) cur.fields[r.metric] = r.source_field; else delete cur.fields[r.metric];
    if (r.captured_at >= cur.at) { cur.at = r.captured_at; cur.source = src.label; }
    out.set(r.target_id, cur);
  }
  return out;
}

/** Likes, comments, shares and saves together: the reactions a post earned, whatever the platform calls them. */
export const engagement = (v: Partial<Record<ResultMetric, number>>) => (v.likes ?? 0) + (v.comments ?? 0) + (v.shares ?? 0) + (v.saves ?? 0);
/** True when at least one reaction count came back, so a post with only views or reach is not ranked as 0 reactions. */
export const hasReactions = (v: Partial<Record<ResultMetric, number>>) =>
  v.likes !== undefined || v.comments !== undefined || v.shares !== undefined || v.saves !== undefined;

export interface SentTarget {
  id: string; platform: string; published_at: string; scheduled_at: string | null; permalink: string | null;
  confirmation: string | null; hand: boolean; campaign: string | null;
}

export interface Summary {
  sent: number; withLink: number; onTime: number; timed: number; medianDelayMin: number | null;
  totals: Partial<Record<ResultMetric, number>>; withNumbers: number;
  /** How many posts each total adds up. Fewer than withNumbers means some posts had no number for that measure. */
  counted: Partial<Record<ResultMetric, number>>;
  /** Posts with at least one reaction count (likes, comments, shares or saves). */
  withReactions: number;
}

const ON_TIME_MIN = 30;

/** Totals for a set of posts that went out. "On time" is within 30 minutes of the scheduled time. */
export function summarize(targets: SentTarget[], results: Map<string, Latest>): Summary {
  const delays: number[] = [];
  const totals: Partial<Record<ResultMetric, number>> = {};
  const counted: Partial<Record<ResultMetric, number>> = {};
  let withLink = 0;
  let withNumbers = 0;
  let withReactions = 0;
  for (const t of targets) {
    if (t.permalink) withLink++;
    if (t.scheduled_at) delays.push(Math.max(0, (new Date(t.published_at).getTime() - new Date(t.scheduled_at).getTime()) / 60_000));
    const r = results.get(t.id);
    if (r) {
      withNumbers++;
      if (hasReactions(r.values)) withReactions++;
      for (const m of RESULT_METRICS) {
        if (NOT_TOTALLED.has(m) || r.values[m] === undefined) continue;
        totals[m] = (totals[m] ?? 0) + r.values[m]!;
        counted[m] = (counted[m] ?? 0) + 1;
      }
    }
  }
  delays.sort((a, b) => a - b);
  const mid = delays.length ? delays[Math.floor((delays.length - 1) / 2)]! : null;
  return {
    sent: targets.length, withLink, onTime: delays.filter((d) => d <= ON_TIME_MIN).length, timed: delays.length,
    medianDelayMin: mid === null ? null : Math.round(mid), totals, withNumbers, counted, withReactions,
  };
}

/** "45 min", "3 h" or "2 days": a delay in words. */
export function delayText(minutes: number): string {
  if (minutes < 1) return '0 min';
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

/** A cell for a spreadsheet: quoted, and never read as a formula. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Platforms Own Your Post reads post numbers from by itself, for posts it sent (migrations 0039, 0058 and 0069). */
export const READ_PLATFORMS: ReadonlySet<string> = new Set(['instagram', 'facebook_page', 'threads', 'bluesky', 'mastodon', 'youtube', 'pinterest', 'x']);
const READ_LABELS: Record<string, string> = {
  instagram: 'Instagram', facebook_page: 'Facebook', threads: 'Threads', bluesky: 'Bluesky', mastodon: 'Mastodon', youtube: 'YouTube', pinterest: 'Pinterest', x: 'X',
};
const MEASURES: Record<string, string> = {
  instagram: 'views, reach (Instagram’s own estimate), likes, comments, shares and saves',
  facebook_page: 'reactions, comments and shares, plus views and reach on posts that are not Reels',
  threads: 'views, likes, replies and shares',
  bluesky: 'likes, replies, reposts and bookmarks',
  mastodon: 'favourites, replies and boosts',
  youtube: 'views, likes and comments',
  pinterest: 'impressions, saves, comments and reactions',
  x: 'views, likes, replies, reposts and bookmarks',
};

export interface ResultRead { outcome: 'read' | 'nothing' | 'failed'; error_code: string | null; read_at: string | null; retry_at: string | null }

/**
 * One plain sentence under a post Own Your Post sent itself: what it reads and when, or why the last read failed.
 * Null for platforms and posts it does not read.
 */
export function autoReadNote(platform: string, sentBySentStamp: boolean, read: ResultRead | undefined): string | null {
  if (!sentBySentStamp || !READ_PLATFORMS.has(platform)) return null;
  const p = READ_LABELS[platform]!;
  const code = read?.outcome === 'failed' ? read.error_code ?? '' : '';
  if (/\.(permission_missing)$/.test(code)) {
    return `${p} did not let Own Your Post read this post's numbers. Connect the account again on the Accounts page and allow reading post numbers.`;
  }
  if (/\.(token_expired)$/.test(code)) return `${p} disconnected this account, so its numbers could not be read. Connect it again on the Accounts page.`;
  if (/^x\.(out_of_credit|usage_cap)$/.test(code)) return `X said this site's X credit or spending limit is used up, so this post's numbers could not be read. Add credit in the X developer console.`;
  if (read?.retry_at) return `${p} asked Own Your Post to wait before reading more numbers. It will try again by itself.`;
  if (code) return `The last try to read this post's numbers from ${p} did not work. Own Your Post will try again at the next reading.`;
  // X charges for each read, so X posts are read only twice (migration 0069).
  if (platform === 'x') return `Own Your Post reads ${MEASURES[platform]} from X by itself, twice: 1 day and 7 days after the post went out. X charges half a cent for each read, from your X credit.`;
  return `Own Your Post reads ${MEASURES[platform]} from ${p} by itself: 1 hour, 6 hours, 1 day, 3 days, 7 days and 30 days after the post went out, then weekly until 90 days.`;
}
