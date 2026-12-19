import 'server-only';
import { latestResults, type Latest, type SentTarget, type Snapshot } from '@/lib/results';
import { mediaOf } from '@/lib/results-media';
import { userClient } from '@/lib/supabase/server';

export interface SentRow extends SentTarget { postId: string; caption: string; handle: string; postType: string | null;
  /** What the post carried: a video, a photo, or neither (from the media it went out with). */
  media: 'video' | 'image' | null;
  /** A destination link sent with the post (overrides.link, e.g. a Pin's link), apart from any link in the words. */
  link: string | null;
}

export interface Row {
  id: string; published_at: string | null; post_type: string | null; permalink: string | null; confirmation: string | null; overrides: { caption?: string; link?: unknown } | null; media: { mime?: unknown }[] | null;
  social_accounts: { platform: string; handle: string; publish_mode: string } | null;
  posts: { id: string; workspace_id: string; base_caption: string; scheduled_at: string | null; campaign: string | null } | null;
}

export const RANGES = [7, 30, 90] as const;
export const rangeOf = (v: unknown) => RANGES.find((d) => String(d) === v) ?? 30;

export const SENT_LIMIT = 5000;
/** Saved numbers read per 100 posts. Newest first, so the latest value of each measure is always among them. */
const SNAPSHOT_LIMIT = 20000;

/** The columns a sent row is read with (also used by Export everything). */
export const SENT_SELECT = 'id, published_at, post_type, media, permalink, confirmation, overrides, social_accounts(platform, handle, publish_mode), posts!inner(id, workspace_id, base_caption, scheduled_at, campaign)';

/** One read row as a sent row, or null when it isn't this business's or lacks what a sent row needs. */
export function sentRowOf(r: Row, workspaceId: string): SentRow | null {
  if (!r.posts || r.posts.workspace_id !== workspaceId || !r.social_accounts || !r.published_at) return null;
  return {
    id: r.id, postId: r.posts.id, platform: r.social_accounts.platform, handle: r.social_accounts.handle, published_at: r.published_at,
    scheduled_at: r.posts.scheduled_at, permalink: r.permalink, confirmation: r.confirmation, hand: r.social_accounts.publish_mode === 'assisted',
    campaign: r.posts.campaign, caption: r.overrides?.caption ?? r.posts.base_caption, postType: r.post_type,
    media: mediaOf(r.media), link: typeof r.overrides?.link === 'string' && r.overrides.link.trim() ? r.overrides.link : null,
  };
}

/** Every post that went out for a business in the last `days` days, newest first, with its latest numbers. */
export async function loadSent(workspaceId: string, days: number): Promise<{ sent: SentRow[]; results: Map<string, Latest>; error: boolean; cutShort: boolean }> {
  const supabase = await userClient();
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await supabase.from('post_targets')
    .select(SENT_SELECT)
    .eq('status', 'published').eq('posts.workspace_id', workspaceId).gte('published_at', since)
    .order('published_at', { ascending: false }).limit(SENT_LIMIT);
  const sent: SentRow[] = [];
  for (const r of (data ?? []) as unknown as Row[]) {
    const row = sentRowOf(r, workspaceId);
    if (row) sent.push(row);
  }
  const ids = sent.map((s) => s.id);
  const snapshots: Snapshot[] = [];
  let numbersFailed = false;
  let numbersCut = false;
  for (let i = 0; i < ids.length; i += 100) {
    const { data: rows, error: rowsError } = await supabase.from('metrics_snapshots').select('target_id, metric, value, captured_at, source_field')
      .in('target_id', ids.slice(i, i + 100)).order('captured_at', { ascending: false }).limit(SNAPSHOT_LIMIT);
    if (rowsError) numbersFailed = true;
    if ((rows ?? []).length >= SNAPSHOT_LIMIT) numbersCut = true;
    snapshots.push(...((rows ?? []) as Snapshot[]));
  }
  return { sent, results: latestResults(snapshots), error: !!error || numbersFailed, cutShort: (data ?? []).length >= SENT_LIMIT || numbersCut };
}
