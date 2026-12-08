import 'server-only';
import { safeImage } from '@/lib/safe-fetch';
import { createHash } from 'node:crypto';
import {
  apifyResearch, isSafeImageUrl, mineDemand, queryKey, rankPosts, sampleResearch, tiktokResearchProvider,
  type DemandSignal, type RankedPost, type ResearchPost, type ResearchProvider, type ResearchQuery,
} from '@sentstamp/slideshow';
import { adminClient } from '@/lib/supabase/admin';

const DAY = 86_400_000;

export interface ResearchBundle {
  posts: RankedPost[];
  demand: DemandSignal[];
  source: 'cache' | 'live' | 'sample';
  note: string;
}

function providers(): ResearchProvider[] {
  const out: ResearchProvider[] = [];
  if (process.env.APIFY_TOKEN) {
    out.push(apifyResearch({
      token: process.env.APIFY_TOKEN,
      ...(process.env.APIFY_TIKTOK_ACTOR ? { tiktokActor: process.env.APIFY_TIKTOK_ACTOR } : {}),
      ...(process.env.APIFY_PINTEREST_ACTOR ? { pinterestActor: process.env.APIFY_PINTEREST_ACTOR } : {}),
    }));
  }
  if (process.env.TIKTOK_RESEARCH_TOKEN) out.push(tiktokResearchProvider({ accessToken: process.env.TIKTOK_RESEARCH_TOKEN }));
  return out;
}

export function researchConfigured(): boolean {
  return !!(process.env.APIFY_TOKEN || process.env.TIKTOK_RESEARCH_TOKEN);
}

async function readCache(workspaceId: string, key: string): Promise<ResearchPost[] | null> {
  const { data } = await adminClient().from('slideshow_research_cache').select('payload, fetched_at').eq('workspace_id', workspaceId).eq('query_key', key).maybeSingle();
  if (!data?.fetched_at) return null;
  if (Date.now() - Date.parse(String(data.fetched_at)) > DAY) return null;
  const payload = data.payload as { posts?: ResearchPost[] } | null;
  return Array.isArray(payload?.posts) ? payload.posts : null;
}

async function writeCache(workspaceId: string, key: string, posts: ResearchPost[]) {
  await adminClient().from('slideshow_research_cache').upsert({
    workspace_id: workspaceId, query_key: key, payload: { posts }, fetched_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,query_key' });
}

export async function runResearch(workspaceId: string, query: ResearchQuery, opts: { allowSample: boolean }): Promise<ResearchBundle> {
  const key = createHash('sha256').update(queryKey(query)).digest('hex');
  const cached = await readCache(workspaceId, key);
  if (cached) {
    const posts = rankPosts(cached);
    return { posts, demand: mineDemand(cached.flatMap((p) => p.topComments)), source: 'cache', note: 'Saved from the last day.' };
  }
  const list = providers();
  if (!list.length) {
    if (!opts.allowSample) return { posts: [], demand: [], source: 'sample', note: 'No research key is set.' };
    const sample = sampleResearch(query.niche);
    return { posts: rankPosts(sample), demand: mineDemand(sample.flatMap((p) => p.topComments)), source: 'sample', note: 'Examples only. Set APIFY_TOKEN or TIKTOK_RESEARCH_TOKEN to search live public posts.' };
  }
  const batches = await Promise.all(list.map(async (p) => {
    try { return await p.search(query); } catch (e) { return { error: e instanceof Error ? e.message : 'Research failed.' }; }
  }));
  const errors = batches.filter((b): b is { error: string } => !Array.isArray(b));
  const posts = rankPosts(batches.filter((b): b is ResearchPost[] => Array.isArray(b)).flat());
  if (posts.length) await writeCache(workspaceId, key, posts);
  return {
    posts,
    demand: mineDemand(posts.flatMap((p) => p.topComments)),
    source: 'live',
    note: errors[0]?.error ?? (posts.length ? 'Live results, ranked by how fast they are still being watched and saved.' : 'Nothing came back for that search.'),
  };
}

export async function downloadImage(url: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  if (!isSafeImageUrl(url)) return null;
  return safeImage(url, { maxBytes: 8_000_000, totalMs: 15_000 });
}
