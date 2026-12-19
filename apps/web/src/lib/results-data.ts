import 'server-only';
import { latestResults, type Latest, type SentTarget, type Snapshot } from '@/lib/results';
import { mediaOf } from '@/lib/results-media';
import { readPages } from '@/lib/paged';
import { userClient } from '@/lib/supabase/server';

export interface SentRow extends SentTarget { postId: string; caption: string; handle: string; postType: string | null;
  /** What the post carried: a video, a photo, or neither (from the media it went out with). */
  media: 'video' | 'image' | null;
  /** A destination link sent with the post (overrides.link, e.g. a Pin's link), apart from any link in the words. */
  link: string | null;
}

interface Row {
  id: string; published_at: string | null; post_type: string | null; permalink: string | null; confirmation: string | null; overrides: { caption?: string; link?: unknown } | null; media: { mime?: unknown }[] | null;
  social_accounts: { platform: string; handle: string; publish_mode: string } | null;
  posts: { id: string; workspace_id: string; base_caption: string; scheduled_at: string | null; campaign: string | null } | null;
}

export const RANGES = [7, 30, 90] as const;
export const rangeOf = (v: unknown) => RANGES.find((d) => String(d) === v) ?? 30;

export const SENT_LIMIT = 5000;
/** Saved numbers read per 100 posts. Newest first, so the latest value of each measure is always among them. */
const SNAPSHOT_LIMIT = 20000;

/**
 * Every post that went out for a business in the last `days` days, newest first, with its latest numbers. Reads page
 * by page (one read returns at most 1,000 rows), up to `limit` posts; `cutShort` says more were left.
 */
export async function loadSent(workspaceId: string, days: number, limit = SENT_LIMIT): Promise<{ sent: SentRow[]; results: Map<string, Latest>; error: boolean; cutShort: boolean }> {
  const supabase = await userClient();
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const targets = await readPages<Row>((from, to) => supabase.from('post_targets')
    .select('id, published_at, post_type, media, permalink, confirmation, overrides, social_accounts(platform, handle, publish_mode), posts!inner(id, workspace_id, base_caption, scheduled_at, campaign)')
    .eq('status', 'published').eq('posts.workspace_id', workspaceId).gte('published_at', since)
    .order('published_at', { ascending: false }).order('id', { ascending: false }).range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>, limit);
  const sent: SentRow[] = [];
  for (const r of targets.rows) {
    if (!r.posts || r.posts.workspace_id !== workspaceId || !r.social_accounts || !r.published_at) continue;
    sent.push({
      id: r.id, postId: r.posts.id, platform: r.social_accounts.platform, handle: r.social_accounts.handle, published_at: r.published_at,
      scheduled_at: r.posts.scheduled_at, permalink: r.permalink, confirmation: r.confirmation, hand: r.social_accounts.publish_mode === 'assisted',
      campaign: r.posts.campaign, caption: r.overrides?.caption ?? r.posts.base_caption, postType: r.post_type,
      media: mediaOf(r.media), link: typeof r.overrides?.link === 'string' && r.overrides.link.trim() ? r.overrides.link : null,
    });
  }
  const ids = sent.map((s) => s.id);
  const snapshots: Snapshot[] = [];
  let numbersFailed = false;
  let numbersCut = false;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const read = await readPages<Snapshot>((from, to) => supabase.from('metrics_snapshots').select('target_id, metric, value, captured_at, source_field')
      .in('target_id', chunk).order('captured_at', { ascending: false }).order('id', { ascending: false }).range(from, to) as unknown as PromiseLike<{ data: Snapshot[] | null; error: unknown }>, SNAPSHOT_LIMIT);
    if (read.error) numbersFailed = true;
    if (read.cutShort) numbersCut = true;
    snapshots.push(...read.rows);
  }
  return { sent, results: latestResults(snapshots), error: targets.error || numbersFailed, cutShort: targets.cutShort || numbersCut };
}
