'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { readBlueskyNumbers, type BlueskyTarget } from '@/lib/bluesky-numbers';
import { practiceMode } from '@/lib/dev/fixture-client';
import { rangeOf } from '@/lib/results-data';
import { adminClient } from '@/lib/supabase/admin';

/**
 * Reads the public counts for this business's hand-posted Bluesky posts in the range shown and saves them as
 * results, each with the Bluesky field it came from. Posts Own Your Post sent itself are read on a schedule by
 * /api/results, so they are left to that.
 */
export async function refreshBluesky(workspaceId: string, form: FormData) {
  await requireWorkspaceAction(workspaceId, 'post.draft');
  const days = rangeOf(String(form.get('days') ?? ''));
  const back = (notice: string, n = 0): never => redirect(`/w/${workspaceId}/results?days=${days}&notice=${notice}&n=${n}`);
  if (practiceMode()) back('bluesky_read', 3);

  const db = adminClient();
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data } = await db.from('post_targets')
    .select('id, platform_post_id, permalink, social_accounts!inner(platform), posts!inner(workspace_id)')
    .eq('status', 'published').eq('posts.workspace_id', workspaceId).eq('social_accounts.platform', 'bluesky').gte('published_at', since)
    // Hand-posted only, before the limit, so newer automatic posts cannot crowd them out.
    .or('confirmation.is.null,confirmation.eq.owner_marked')
    .order('published_at', { ascending: false }).limit(200);
  type Row = { id: string; platform_post_id: string | null; permalink: string | null };
  const targets: BlueskyTarget[] = ((data ?? []) as unknown as Row[])
    .map((t) => ({ id: t.id, platformPostId: t.platform_post_id, permalink: t.permalink }));
  if (!targets.length) back('bluesky_none');

  let numbers;
  try {
    numbers = await readBlueskyNumbers(targets);
  } catch {
    back('bluesky_down');
  }
  let saved = 0;
  for (const [targetId, metrics] of numbers!) {
    // The targets were read for this workspace above, by someone allowed to draft posts.
    const { error } = await db.rpc('results_record', { p_target_id: targetId, p_label: 'Bluesky', p_metrics: metrics });
    if (!error) saved++;
  }
  back(saved ? 'bluesky_read' : numbers!.size ? 'bluesky_not_saved' : 'bluesky_no_links', saved);
}
