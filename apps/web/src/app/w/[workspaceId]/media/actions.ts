'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { mediaStore } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILTERS = new Set(['unused', 'undescribed']);

function back(workspaceId: string, form: FormData | undefined, notice: string, n?: number): never {
  const show = String(form?.get('show') ?? '');
  const q = new URLSearchParams({ notice });
  if (FILTERS.has(show)) q.set('show', show);
  if (n !== undefined) q.set('n', String(n));
  const count = Number(form?.get('count'));
  if (Number.isSafeInteger(count) && count > 0) q.set('count', String(count));
  redirect(`/w/${workspaceId}/media?${q}`);
}

// Deletes one photo no post uses. The record goes first: the database refuses if a post holds the photo,
// even one attached a moment ago, so a file is never removed from under a post. Then the stored file.
// A photo on any post, even a cancelled or published one, stays, because that post's page still shows it.
async function removeOne(workspaceId: string, orgId: string, userId: string, assetId: string): Promise<'removed' | 'in_use' | 'failed'> {
  const db = adminClient();
  const { data: asset } = await db.from('media_assets').select('id, r2_key, post_media(post_id)')
    .eq('id', assetId).eq('workspace_id', workspaceId).maybeSingle();
  if (!asset) return 'failed';
  if ((asset.post_media as unknown[]).length > 0) return 'in_use';

  await db.from('media_renditions').delete().eq('asset_id', assetId);
  const { error } = await db.from('media_assets').delete().eq('id', assetId).eq('workspace_id', workspaceId);
  if (error) return error.code === '23503' ? 'in_use' : 'failed'; // 23503: a post took it meanwhile
  try {
    await mediaStore().delete(asset.r2_key);
  } catch (e) {
    // The record is gone, so nothing can use the file; it only takes up space until a cleanup removes it.
    console.error('photo file left behind', asset.r2_key, (e as Error).message);
  }
  await db.from('audit_log').insert({
    org_id: orgId, workspace_id: workspaceId, actor_kind: 'user', actor_id: userId,
    action: 'media.delete', subject_type: 'media_asset', subject_id: assetId, before: { key: asset.r2_key },
  });
  return 'removed';
}

export async function removePhoto(workspaceId: string, assetId: string, form?: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'media.upload');
  back(workspaceId, form, await removeOne(workspaceId, workspace.org_id, userId, assetId));
}

/** Deletes every ticked photo that no post uses. Photos on a post are left alone and counted. */
export async function removePhotos(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'media.upload');
  const ids = [...new Set(form.getAll('photo').map(String).filter((id) => UUID.test(id)))].slice(0, 200);
  if (!ids.length) back(workspaceId, form, 'none_picked');
  let removed = 0;
  for (const id of ids) if ((await removeOne(workspaceId, workspace.org_id, userId, id)) === 'removed') removed++;
  back(workspaceId, form, removed === ids.length ? 'removed_many' : 'removed_some', removed);
}

/** Saves a photo's description, which screen readers read out and Own Your Post sends with the photo. */
export async function saveDescription(workspaceId: string, assetId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'media.upload');
  const { error } = await adminClient().rpc('set_media_alt', {
    p_actor: userId, p_workspace_id: workspaceId, p_asset_id: assetId, p_alt: String(form.get('alt') ?? '').slice(0, 1000),
  });
  back(workspaceId, form, error ? 'failed' : 'described');
}

// Puts one proposed photo or video on every post it was proposed for (migration 0029). The consent box,
// where the business requires it, is the person's own tick; without it the database refuses.
export async function applyProposals(workspaceId: string, assetId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(assetId)) back(workspaceId, form, 'failed');
  // Only the posts the person was shown, never more.
  const postIds = [...new Set(form.getAll('post').map(String).filter((id) => UUID.test(id)))].slice(0, 2000); // the most the Library shows
  if (!postIds.length) back(workspaceId, form, 'failed');
  const { data, error } = await adminClient().rpc('apply_media_proposals', {
    p_actor: userId, p_workspace_id: workspaceId, p_asset_id: assetId, p_post_ids: postIds, p_child_ok: form.get('child_ok') === 'on',
  });
  if (error) back(workspaceId, form, /child_consent_needed/.test(error.message) ? 'consent_needed' : 'failed');
  const r = (data ?? {}) as { applied?: number; skipped?: number };
  back(workspaceId, form, r.skipped ? 'applied_some' : 'applied', r.applied ?? 0);
}

export async function dismissProposals(workspaceId: string, assetId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(assetId)) back(workspaceId, form, 'failed');
  const { error } = await adminClient().rpc('dismiss_media_proposals', { p_actor: userId, p_workspace_id: workspaceId, p_asset_id: assetId });
  back(workspaceId, form, error ? 'failed' : 'dismissed');
}

// Every item at once: one consent tick for all of them, each item applied only to the posts shown with it
// (fields "pair" = "<asset id>:<post id>"). Stops at the first item the database refuses; items done
// before it stay done and say so.
export async function applyAllProposals(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const byAsset = new Map<string, string[]>();
  for (const raw of form.getAll('pair').map(String).slice(0, 2000)) {
    const [asset, post] = raw.split(':');
    if (!asset || !post || !UUID.test(asset) || !UUID.test(post)) continue;
    byAsset.set(asset, [...(byAsset.get(asset) ?? []), post]);
  }
  if (!byAsset.size) back(workspaceId, form, 'failed');
  let applied = 0;
  let skipped = 0;
  for (const [asset, posts] of byAsset) {
    const { data, error } = await adminClient().rpc('apply_media_proposals', {
      p_actor: userId, p_workspace_id: workspaceId, p_asset_id: asset, p_post_ids: posts, p_child_ok: form.get('child_ok') === 'on',
    });
    if (error) {
      if (applied) back(workspaceId, form, 'applied_stopped', applied);
      back(workspaceId, form, /child_consent_needed/.test(error.message) ? 'consent_needed' : 'failed');
    }
    const r = (data ?? {}) as { applied?: number; skipped?: number };
    applied += r.applied ?? 0;
    skipped += r.skipped ?? 0;
  }
  back(workspaceId, form, skipped ? 'applied_some' : 'applied', applied);
}

