// Public-post research. A provider fetches. This file only ranks and reads what came back.
// Nothing here logs into TikTok or Pinterest.

export interface ResearchComment {
  text: string;
  likes: number;
}

export interface ResearchPost {
  id: string;
  source: 'tiktok' | 'pinterest' | 'tiktok_research';
  url: string;
  author: string;
  caption: string;
  slideCount: number | null;
  views: number;
  likes: number;
  comments: number;
  saves: number;
  postedAt: string | null;
  thumbnailUrl: string | null;
  imageUrls: string[];
  topComments: ResearchComment[];
}

export interface ResearchQuery {
  niche: string;
  keywords: string[];
  hashtags: string[];
  accounts: string[];
  limit: number;
}

export interface ResearchProvider {
  readonly id: string;
  search(query: ResearchQuery): Promise<ResearchPost[]>;
}

export interface RankedPost extends ResearchPost {
  /** Engagement per day since the post. Higher means it is still moving. */
  velocity: number;
}

const DAY = 86_400_000;

export function engagement(post: Pick<ResearchPost, 'views' | 'likes' | 'comments' | 'saves'>): number {
  return post.views + post.likes * 10 + post.comments * 20 + post.saves * 30;
}

/** Views and saves, divided by age. A post with no date is treated as 14 days old so it cannot outrank a fresh one by hiding its age. */
export function rankPosts(posts: ResearchPost[], now = Date.now()): RankedPost[] {
  return posts.map((post) => {
    const posted = post.postedAt ? Date.parse(post.postedAt) : NaN;
    const ageMs = Number.isFinite(posted) ? Math.max(6 * 3_600_000, now - posted) : 14 * DAY;
    const velocity = engagement(post) / (ageMs / DAY);
    return { ...post, velocity: Math.round(velocity) };
  }).sort((a, b) => b.velocity - a.velocity || b.views - a.views);
}

export interface DemandSignal {
  theme: string;
  count: number;
  examples: string[];
}

const STOP = new Set([
  'the', 'a', 'an', 'to', 'and', 'or', 'of', 'for', 'in', 'on', 'is', 'it', 'this', 'that', 'you', 'your',
  'i', 'we', 'do', 'does', 'how', 'what', 'why', 'when', 'where', 'can', 'could', 'would', 'please', 'me',
  'my', 'with', 'from', 'are', 'be', 'have', 'has', 'just', 'so', 'if', 'at', 'as', 'any', 'youre', 'dont',
  'did', 'was', 'were', 'but', 'not', 'they', 'them', 'our', 'out', 'up', 'about', 'into', 'than', 'then',
]);

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9\s']/g, ' ').split(/\s+/).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w.length > 2 && !STOP.has(w));
}

/**
 * Recurring asks in the comments. A theme's count is how many comments mention it,
 * not a guess at reach. Comments that are not questions still count when the same
 * word shows up again.
 */
export function mineDemand(comments: readonly { text: string; likes?: number }[]): DemandSignal[] {
  const buckets = new Map<string, { count: number; examples: string[] }>();
  for (const comment of comments) {
    const text = comment.text.replace(/\s+/g, ' ').trim();
    if (text.length < 3) continue;
    const words = [...new Set(tokens(text))];
    for (const theme of words) {
      const row = buckets.get(theme) ?? { count: 0, examples: [] };
      row.count += 1;
      if (row.examples.length < 3 && !row.examples.includes(text)) row.examples.push(text.slice(0, 180));
      buckets.set(theme, row);
    }
  }
  return [...buckets.entries()]
    .filter(([, row]) => row.count >= 2)
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([theme, row]) => ({ theme, count: row.count, examples: row.examples }));
}

export function queryKey(query: ResearchQuery): string {
  const norm = (xs: string[]) => [...new Set(xs.map((s) => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))].sort();
  return JSON.stringify({
    niche: query.niche.trim().toLowerCase(),
    keywords: norm(query.keywords),
    hashtags: norm(query.hashtags),
    accounts: norm(query.accounts),
    limit: query.limit,
  });
}

/** Example rows for the screen when no research key is configured. Not live data. */
export function sampleResearch(niche: string): ResearchPost[] {
  const stamp = '2026-11-20T15:00:00.000Z';
  return [
    {
      id: 'sample-1', source: 'tiktok', url: 'https://www.tiktok.com/@example/photo/1', author: 'example',
      caption: `5 things I wish I knew about ${niche || 'this'} sooner`, slideCount: 5,
      views: 180_000, likes: 14_200, comments: 860, saves: 9_400, postedAt: stamp,
      thumbnailUrl: null, imageUrls: [],
      topComments: [
        { text: 'Any recipes for the weekend version?', likes: 40 },
        { text: 'How do you make the recipes without a mixer?', likes: 12 },
        { text: 'Recipes please, the simple ones', likes: 9 },
        { text: 'Where do you buy the paper?', likes: 4 },
        { text: 'Where do you buy the good paper?', likes: 2 },
      ],
    },
    {
      id: 'sample-2', source: 'pinterest', url: 'https://www.pinterest.com/pin/example', author: 'example.pins',
      caption: 'A quiet before and after', slideCount: 4,
      views: 22_000, likes: 900, comments: 40, saves: 3_100, postedAt: '2026-10-01T15:00:00.000Z',
      thumbnailUrl: null, imageUrls: [], topComments: [],
    },
  ];
}
