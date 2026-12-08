// TikTok Research API (official, restricted access). This is not the Content Posting API.
// https://developers.tiktok.com/doc/research-api-get-started and video query docs.
// Without a research access token the provider is not constructed. With one, this sends the
// documented query. Eligibility is the owner's; a refusal comes back as an error, not fake rows.
import type { ResearchPost, ResearchProvider, ResearchQuery } from './research.ts';

type FetchFn = typeof fetch;

export interface TikTokResearchOptions {
  accessToken: string;
  fetch?: FetchFn;
  now?: () => Date;
}

/** The JSON body for /v2/research/video/query/. Dates are YYYYMMDD, inclusive, max 30 days. */
export function researchQueryBody(query: ResearchQuery, now = new Date()): { query: unknown; max_count: number; start_date: string; end_date: string } {
  const values = [
    ...query.keywords.map((k) => k.trim()),
    ...query.hashtags.map((h) => h.replace(/^#/, '').trim()),
    ...query.accounts.map((a) => a.replace(/^@/, '').trim()),
  ].filter(Boolean).slice(0, 10);
  const end = new Date(now);
  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 30);
  const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');
  const and = values.length
    ? [{ operation: 'IN', field_name: 'keyword', field_values: values }]
    : [{ operation: 'IN', field_name: 'keyword', field_values: [query.niche || 'slideshow'] }];
  return {
    query: { and },
    max_count: Math.min(100, Math.max(1, query.limit)),
    start_date: day(start),
    end_date: day(end),
  };
}

export function tiktokResearchProvider(opts: TikTokResearchOptions): ResearchProvider {
  const http = opts.fetch ?? fetch;
  return {
    id: 'tiktok-research',
    async search(query: ResearchQuery): Promise<ResearchPost[]> {
      const body = researchQueryBody(query, opts.now?.() ?? new Date());
      const res = await http('https://open.tiktokapis.com/v2/research/video/query/?fields=id,video_description,create_time,share_count,view_count,like_count,comment_count,username', {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({})) as {
        data?: { videos?: Record<string, unknown>[] };
        error?: { code?: string; message?: string };
      };
      if (!res.ok || (json.error?.code && json.error.code !== 'ok')) {
        const code = json.error?.code || `http_${res.status}`;
        throw new Error(code === 'access_token_invalid' || res.status === 401 || res.status === 403
          ? 'TikTok Research API refused this token. Access is a separate approval from posting.'
          : `TikTok Research API refused the query (${code}).`);
      }
      return (json.data?.videos ?? []).map((row) => ({
        id: String(row.id ?? ''),
        source: 'tiktok_research' as const,
        url: row.id ? `https://www.tiktok.com/@${row.username || 'user'}/video/${row.id}` : '',
        author: String(row.username ?? ''),
        caption: String(row.video_description ?? '').slice(0, 2000),
        slideCount: null,
        views: Number(row.view_count ?? 0) || 0,
        likes: Number(row.like_count ?? 0) || 0,
        comments: Number(row.comment_count ?? 0) || 0,
        saves: Number(row.share_count ?? 0) || 0,
        postedAt: typeof row.create_time === 'number' ? new Date(row.create_time * 1000).toISOString() : null,
        thumbnailUrl: null,
        imageUrls: [],
        topComments: [],
      })).filter((p) => p.id);
    },
  };
}
