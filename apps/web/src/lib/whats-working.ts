// "What's working" on the Results page: the same post side by side on each platform, average numbers per post
// (never totals, so a platform with more posts does not look better just for that), and the posts that did
// worst. Pure, so the arithmetic is testable without a database. Only saved numbers are used; nothing is guessed.
import { READ_PLATFORMS, engagement, type Latest, type ResultMetric, type SentTarget } from './results';

export interface WorkingRow extends SentTarget {
  postId: string; caption: string; postType: string | null; handle?: string;
  media?: 'video' | 'image' | null; link?: string | null;
}

/** A group needs this many posts with numbers before its average is shown as a finding. */
export const MIN_TO_COMPARE = 3;
/** Numbers keep climbing for about a day, so "didn't land" only looks at posts at least this old. */
export const SETTLE_HOURS = 24;

/** A web address in the words: "https://…", "www.…" or a bare "name.io". */
const LINK = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|io|co|app|net|org|dev|ai|me|so|xyz|ly)\b/i;
export const hasLink = (caption: string) => LINK.test(caption);
/** A link in the words, or a destination link sent with the post (a Pin's link). */
export const linked = (s: Pick<WorkingRow, 'caption' | 'link'>) => !!s.link || hasLink(s.caption);

export type Kind = 'Video' | 'Photo' | 'Story' | 'Document' | 'Words only';
/**
 * The kind of post, from its type and the files it went out with. Stories and documents are their own kinds; a
 * Pin or any other type is a video or a photo by its files, so a video Pin counts as video.
 */
export function kindOf(postType: string | null, media: 'video' | 'image' | null = null): Kind {
  if (postType === 'story') return 'Story';
  if (postType === 'document') return 'Document';
  if (media === 'video' || postType === 'video' || postType === 'reel_short') return 'Video';
  if (media === 'image' || postType === 'feed_image' || postType === 'carousel') return 'Photo';
  return 'Words only';
}

/** `read`: numbers are saved. `readable`: Own Your Post reads this post's numbers by itself, so they are on the way. */
export interface Cell {
  targetId: string; platform: string; handle: string | null; views: number | null;
  /** Likes, comments, shares and saves together, only when every one the platform gives is saved (see complete()). */
  reactions: number | null;
  /** Some reaction counts are saved but not all, so no total is shown or ranked. */
  partial: boolean;
  read: boolean; readable: boolean;
}

/**
 * The reaction counts each platform's reader gives (the connectors' fetchPostMetrics). A total is used only when
 * all of them are saved: a missing one would count as 0 and make a post look worse than it did.
 * Instagram gives likes, comments, shares and saves from its insights, or only likes and comments when insights
 * are refused; the field the likes count was saved from says which. Facebook gives shares on posts but not on
 * anything with a video (videos, reels, video stories). Numbers typed in by hand (no platform field) need likes and
 * comments.
 */
const NEEDED: Record<string, readonly ResultMetric[]> = {
  x: ['likes', 'comments', 'shares', 'saves'], bluesky: ['likes', 'comments', 'shares', 'saves'],
  threads: ['likes', 'comments', 'shares'], mastodon: ['likes', 'comments', 'shares'],
  youtube: ['likes', 'comments'], pinterest: ['likes', 'comments', 'saves'],
};
const BASIC: readonly ResultMetric[] = ['likes', 'comments'];
const ALL: readonly ResultMetric[] = ['likes', 'comments', 'shares', 'saves'];

type Post = Pick<WorkingRow, 'platform' | 'postType' | 'media'>;

export function neededFor(s: Post, r: Pick<Latest, 'fields'>): readonly ResultMetric[] {
  // Which way the reactions were read, from where the likes count came from (not views or reach, kept from older reads).
  const likesFrom = r.fields.likes;
  if (!likesFrom) return BASIC; // typed in by hand
  if (s.platform === 'instagram') return likesFrom === 'Instagram: likes' ? ALL : BASIC;
  if (s.platform === 'facebook_page') {
    const video = s.media === 'video' || s.postType === 'video' || s.postType === 'reel_short';
    return video ? BASIC : ['likes', 'comments', 'shares'];
  }
  return NEEDED[s.platform] ?? BASIC;
}
export const complete = (s: Post, r: Pick<Latest, 'values' | 'fields'>) =>
  neededFor(s, r).every((m) => r.values[m] !== undefined);
/** A post's reactions (likes, comments, shares and saves together), or null unless every count its platform gives is in. */
export const reactionsOf = (s: Post, r: Latest | undefined): number | null =>
  r && complete(s, r) ? engagement(r.values) : null;

/** `best` is the target (one account's copy of the post) with the most reactions, so two accounts on one platform are never mixed up. */
export interface CrossPost { postId: string; caption: string; publishedAt: string; cells: Cell[]; best: string | null }

/** Same rule as results_due (migration 0069): a post Own Your Post sent itself, on a platform it reads. */
export const readsItself = (s: SentTarget) =>
  READ_PLATFORMS.has(s.platform) && (s.confirmation === 'read_back' || s.confirmation === 'accepted_only') && (s.platform === 'bluesky' || !s.hand);

const cellOf = (s: WorkingRow, results: Map<string, Latest>): Cell => {
  const r = results.get(s.id);
  const reactions = reactionsOf(s, r);
  const any = !!r && ALL.some((m) => r.values[m] !== undefined);
  return {
    targetId: s.id, platform: s.platform, handle: s.handle ?? null, read: !!r, readable: readsItself(s),
    views: r?.values.views ?? null, reactions, partial: any && reactions === null,
  };
};

/**
 * Posts that went to two or more platforms, newest first, with each platform's numbers. `best` is the platform
 * with the most reactions (views break a tie), named by its target id, or null while no platform has a reaction yet.
 */
export function crossPosts(rows: WorkingRow[], results: Map<string, Latest>): CrossPost[] {
  const byPost = new Map<string, WorkingRow[]>();
  for (const s of rows) byPost.set(s.postId, [...(byPost.get(s.postId) ?? []), s]);
  const out: CrossPost[] = [];
  for (const [postId, list] of byPost) {
    if (new Set(list.map((s) => s.platform)).size < 2) continue;
    const cells = list.map((s) => cellOf(s, results)).sort((a, b) => a.platform.localeCompare(b.platform) || (a.handle ?? '').localeCompare(b.handle ?? ''));
    let best: Cell | null = null;
    for (const c of cells) {
      if (!c.reactions) continue;
      if (!best || c.reactions > best.reactions! || (c.reactions === best.reactions && (c.views ?? 0) > (best.views ?? 0))) best = c;
    }
    const first = list.reduce((a, b) => (a.published_at <= b.published_at ? a : b));
    out.push({ postId, caption: first.caption, publishedAt: first.published_at, cells, best: best?.targetId ?? null });
  }
  return out.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export interface Average {
  key: string; posts: number;
  /** Posts with a reaction count, and their average reactions. */
  withReactions: number; reactions: number | null;
  /** Posts with a view count, and their average views. */
  withViews: number; views: number | null;
  /** True once enough posts have numbers for the average to mean something. */
  enough: boolean;
}

/** Average reactions and views per post for each group, most posts first. */
export function averages(rows: WorkingRow[], results: Map<string, Latest>, key: (s: WorkingRow) => string): Average[] {
  const groups = new Map<string, { posts: number; r: number[]; v: number[] }>();
  for (const s of rows) {
    const g = groups.get(key(s)) ?? { posts: 0, r: [], v: [] };
    g.posts++;
    const c = cellOf(s, results);
    if (c.reactions !== null) g.r.push(c.reactions);
    if (c.views !== null) g.v.push(c.views);
    groups.set(key(s), g);
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return [...groups.entries()].map(([k, g]) => ({
    key: k, posts: g.posts, withReactions: g.r.length, reactions: avg(g.r), withViews: g.v.length, views: avg(g.v),
    enough: Math.max(g.r.length, g.v.length) >= MIN_TO_COMPARE,
  })).sort((a, b) => b.posts - a.posts || a.key.localeCompare(b.key));
}

export interface Flop { row: WorkingRow; reactions: number; views: number | null }

const REACTIONS = ['likes', 'comments', 'shares', 'saves'] as const;
/** True when every reaction count kept for the post was saved at least a day after it went out. */
export function settled(s: SentTarget, r: Latest): boolean {
  const after = new Date(s.published_at).getTime() + SETTLE_HOURS * 3_600_000;
  const times = REACTIONS.filter((m) => r.values[m] !== undefined).map((m) => r.times[m]);
  return times.length > 0 && times.every((t) => t !== undefined && new Date(t).getTime() >= after);
}

/**
 * The posts that did worst: every reaction count read at least a day after the post went out (an early count is
 * not a result yet), fewest reactions first (fewer views first on a tie). Posts in `skip` (the best posts already
 * shown) are left out.
 */
export function didntLand(rows: WorkingRow[], results: Map<string, Latest>, skip: ReadonlySet<string> = new Set(), limit = 5): Flop[] {
  return rows.flatMap((s) => {
    const r = results.get(s.id);
    if (skip.has(s.id) || !r || !settled(s, r)) return [];
    const c = cellOf(s, results);
    return c.reactions === null ? [] : [{ row: s, reactions: c.reactions, views: c.views }];
  }).sort((a, b) => a.reactions - b.reactions || (a.views ?? 0) - (b.views ?? 0)).slice(0, limit);
}

/** 1283.4 -> "1,283", 2.25 -> "2.3". */
export const avgText = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 });
