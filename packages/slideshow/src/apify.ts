// Apify's HTTP API, called with the owner's APIFY_TOKEN. This does not open a browser and does
// not store a TikTok or Pinterest password. Which actor runs is an env setting, because actor
// inputs change. Docs: https://docs.apify.com/api/v2#/reference/actors/run-actor-sync-get-dataset-items
import type { ResearchComment, ResearchPost, ResearchProvider, ResearchQuery } from './research.ts';

type FetchFn = typeof fetch;

export interface ApifyOptions {
  token: string;
  /** Actor id such as clockworks/tiktok-scraper. Slashes are sent as tildes, which is Apify's URL form. */
  tiktokActor?: string;
  pinterestActor?: string;
  fetch?: FetchFn;
  /** Defaults to 90 seconds. Sync runs can be slow. */
  timeoutMs?: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function commentsOf(raw: Record<string, unknown>): ResearchComment[] {
  const lists = [raw.comments, raw.latestComments, raw.commentList];
  const out: ResearchComment[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const text = str(row.text) || str(row.comment) || str(row.body);
      if (!text) continue;
      out.push({ text: text.slice(0, 500), likes: num(row.diggCount ?? row.likes ?? row.likeCount) });
    }
  }
  return out.slice(0, 40);
}

function imagesOf(raw: Record<string, unknown>): string[] {
  const urls: string[] = [];
  const add = (v: unknown) => {
    const s = str(v);
    if (s.startsWith('https://')) urls.push(s);
  };
  add(raw.thumbnail);
  add(raw.thumbnailUrl);
  add(raw.coverUrl);
  add(raw.image);
  const groups = [raw.slideshowImageLinks, raw.images, raw.imageUrls, raw.media];
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      if (typeof item === 'string') add(item);
      else if (item && typeof item === 'object') {
        const row = item as Record<string, unknown>;
        add(row.tiktokLink);
        add(row.downloadLink);
        add(row.url);
        add(row.src);
      }
    }
  }
  return [...new Set(urls)].slice(0, 35);
}

/** Maps one actor row into our post shape. Unknown actors still work if they use common field names. */
export function normalizeApifyItem(raw: unknown, source: 'tiktok' | 'pinterest'): ResearchPost | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const authorObj = row.authorMeta && typeof row.authorMeta === 'object' ? row.authorMeta as Record<string, unknown> : null;
  const author = str(authorObj?.name) || str(row.author) || str(row.username) || str(row.owner) || 'unknown';
  const url = str(row.webVideoUrl) || str(row.url) || str(row.postUrl) || str(row.link) || str(row.pinUrl);
  const caption = str(row.text) || str(row.desc) || str(row.caption) || str(row.title) || str(row.description);
  const id = str(row.id) || str(row.awemeId) || url || caption.slice(0, 40);
  if (!id || (!url && !caption)) return null;
  const images = imagesOf(row);
  const slideCount = images.length ? images.length : row.isSlideshow === true ? num(row.slideCount) || null : null;
  const posted = str(row.createTimeISO) || str(row.createdAt) || str(row.postedAt);
  return {
    id: id.slice(0, 120),
    source,
    url: url || '',
    author,
    caption: caption.slice(0, 2000),
    slideCount,
    views: num(row.playCount ?? row.views ?? row.viewCount ?? row.impressions),
    likes: num(row.diggCount ?? row.likes ?? row.likeCount),
    comments: num(row.commentCount ?? row.commentsCount),
    saves: num(row.collectCount ?? row.saves ?? row.saveCount ?? row.shareCount),
    postedAt: posted && !Number.isNaN(Date.parse(posted)) ? new Date(posted).toISOString() : null,
    thumbnailUrl: images[0] ?? null,
    imageUrls: images,
    topComments: commentsOf(row),
  };
}

// The token goes in the Authorization header, not the address, so request logs never hold it.
function actorUrl(actor: string): string {
  const id = actor.trim().replace(/\//g, '~');
  return new URL(`https://api.apify.com/v2/acts/${id}/run-sync-get-dataset-items`).toString();
}

async function runActor(http: FetchFn, token: string, actor: string, input: unknown, timeoutMs: number): Promise<unknown[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await http(actorUrl(actor), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`Research service refused the run (${res.status}). ${text}`);
    }
    const body = await res.json();
    return Array.isArray(body) ? body : [];
  } finally {
    clearTimeout(timer);
  }
}

export function apifyResearch(opts: ApifyOptions): ResearchProvider {
  const http = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const tiktokActor = opts.tiktokActor || process.env.APIFY_TIKTOK_ACTOR || 'clockworks/tiktok-scraper';
  const pinterestActor = opts.pinterestActor || process.env.APIFY_PINTEREST_ACTOR || 'clockworks/pinterest-scraper';
  return {
    id: 'apify',
    async search(query: ResearchQuery): Promise<ResearchPost[]> {
      const limit = Math.min(20, Math.max(1, query.limit));
      const keywords = query.keywords.map((k) => k.trim()).filter(Boolean);
      const hashtags = query.hashtags.map((h) => h.replace(/^#/, '').trim()).filter(Boolean);
      const accounts = query.accounts.map((a) => a.replace(/^@/, '').trim()).filter(Boolean);
      const jobs: Promise<ResearchPost[]>[] = [];
      if (keywords.length || hashtags.length || accounts.length) {
        jobs.push(runActor(http, opts.token, tiktokActor, {
          searchQueries: keywords,
          hashtags,
          profiles: accounts,
          resultsPerPage: limit,
          commentsPerPost: 20,
          shouldDownloadVideos: false,
          shouldDownloadCovers: false,
          shouldDownloadSlideshowImages: true,
        }, timeoutMs).then((rows) => rows.map((row) => normalizeApifyItem(row, 'tiktok')).filter((p): p is ResearchPost => !!p)));
        jobs.push(runActor(http, opts.token, pinterestActor, {
          queries: [...keywords, ...hashtags.map((h) => `#${h}`)],
          maxItems: limit,
        }, timeoutMs).then((rows) => rows.map((row) => normalizeApifyItem(row, 'pinterest')).filter((p): p is ResearchPost => !!p)));
      }
      const batches = await Promise.all(jobs);
      const seen = new Set<string>();
      const posts: ResearchPost[] = [];
      for (const batch of batches) {
        for (const post of batch) {
          const key = post.url || post.id;
          if (seen.has(key)) continue;
          seen.add(key);
          posts.push(post);
        }
      }
      const photos = posts.filter((p) => p.source === 'pinterest' || (p.slideCount ?? 0) > 0 || p.imageUrls.length > 0);
      return (photos.length ? photos : posts).slice(0, limit * 2);
    },
  };
}
