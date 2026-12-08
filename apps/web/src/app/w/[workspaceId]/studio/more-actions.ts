'use server';

import { createHash, randomBytes } from 'node:crypto';
import {
  composeSlideshow, formatFromFoundPost, redrawSlides,
  type Aspect,
} from '@sentstamp/slideshow';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { practiceMode } from '@/lib/dev/fixture-client';
import { briefFromRow, loadBrand, persistDraft } from '@/lib/slideshow';
import { isModelProvider, modelKeyBinding, studioProviders } from '@/lib/studio-keys';
import { downloadImage } from '@/lib/studio-research';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';
import { adminClient } from '@/lib/supabase/admin';

export async function setResearchOptIn(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'brand.edit');
  const on = form.get('research_opt_in') === 'on';
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/research?notice=${on ? 'research_on' : 'research_off'}`);
  const { error } = await adminClient().from('slideshow_brands').upsert({
    workspace_id: workspaceId, research_opt_in: on, updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id' });
  if (error) redirect(`/w/${workspaceId}/studio/research?notice=failed`);
  await adminClient().from('audit_log').insert({
    org_id: workspace.org_id, workspace_id: workspaceId, actor_kind: 'user', actor_id: userId, action: 'slideshow.research_opt_in',
    subject_type: 'workspace', subject_id: workspaceId, after: { research_opt_in: on },
  });
  redirect(`/w/${workspaceId}/studio/research?notice=${on ? 'research_on' : 'research_off'}`);
}

export async function remakeFoundPost(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const caption = String(form.get('caption') ?? '').trim().slice(0, 2000);
  if (caption.length < 4) redirect(`/w/${workspaceId}/studio/research?notice=thin`);
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/00000000-0000-4000-8000-000800000001?notice=wrote`);
  const brandRow = await loadBrand(workspaceId);
  if (!brandRow?.research_opt_in) redirect(`/w/${workspaceId}/studio/research?notice=research_off`);
  const brand = briefFromRow(brandRow, workspace.name);
  const aspect: Aspect = form.get('aspect') === '4:5' ? '4:5' : '9:16';
  const format = formatFromFoundPost({
    caption, author: String(form.get('author') ?? 'public').slice(0, 40),
    slideCount: Number(form.get('slides') ?? 0) || null,
  });
  const providers = await studioProviders(workspaceId);
  const draft = await composeSlideshow({ brand, format, aspect, text: providers.text, platesOnly: true });
  const urls = form.getAll('image').map(String).slice(0, 4);
  const sources = (await Promise.all(urls.map((url) => downloadImage(url)))).filter((x): x is { bytes: Uint8Array; mime: string } => !!x);
  const redrawn = await redrawSlides(draft, sources, brand, providers.images, aspect);
  const id = await persistDraft({ workspaceId, userId, orgId: workspace.org_id, draft: redrawn, aspect });
  redirect(`/w/${workspaceId}/studio/${id}?notice=${draft.writer === 'model' ? 'wrote' : 'blanks'}`);
}

export async function saveModelKey(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'brand.edit');
  const provider = String(form.get('provider') ?? '');
  const secret = String(form.get('secret') ?? '').trim();
  if (!isModelProvider(provider) || secret.length < 8) redirect(`/w/${workspaceId}/studio/keys?notice=bad_key`);
  if (!hasTokenKey()) redirect(`/w/${workspaceId}/studio/keys?notice=not_ready`);
  if (practiceMode()) redirect(`/w/${workspaceId}/studio/keys?notice=saved_key`);
  const last4 = secret.slice(-4);
  const { error } = await adminClient().from('slideshow_model_keys').upsert({
    workspace_id: workspaceId, provider, ciphertext: seal(tokenKey(), secret, modelKeyBinding(workspaceId, provider)),
    last4, updated_by: userId, updated_at: new Date().toISOString(),
  });
  if (error) redirect(`/w/${workspaceId}/studio/keys?notice=failed`);
  redirect(`/w/${workspaceId}/studio/keys?notice=saved_key`);
}

export async function removeModelKey(workspaceId: string, form: FormData) {
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'brand.edit');
  const provider = String(form.get('provider') ?? '');
  if (!isModelProvider(provider)) redirect(`/w/${workspaceId}/studio/keys?notice=failed`);
  if (!practiceMode()) {
    await adminClient().from('slideshow_model_keys').delete().eq('workspace_id', workspaceId).eq('provider', provider);
    await adminClient().from('audit_log').insert({
      org_id: workspace.org_id, workspace_id: workspaceId, actor_kind: 'user', actor_id: userId, action: 'slideshow.key_remove',
      subject_type: 'workspace', subject_id: workspaceId, after: { provider },
    });
  }
  redirect(`/w/${workspaceId}/studio/keys?notice=removed_key`);
}

export interface MintState { token: string | null; error: string | null }

export async function mintMcpToken(workspaceId: string, _prev: MintState, form: FormData): Promise<MintState> {
  const { userId } = await requireWorkspaceAction(workspaceId, 'api_keys.manage');
  if (!practiceMode() && !hasTokenKey()) return { token: null, error: 'This site cannot store tokens yet.' };
  const label = String(form.get('label') ?? 'agent').trim().slice(0, 40) || 'agent';
  const token = `ssm_${randomBytes(24).toString('base64url')}`;
  if (practiceMode()) return { token, error: null };
  const { error } = await adminClient().from('slideshow_mcp_tokens').insert({
    user_id: userId, workspace_id: workspaceId, label,
    token_hash: createHash('sha256').update(token).digest('hex'),
    prefix: token.slice(0, 12),
  });
  if (error) return { token: null, error: 'The token did not save.' };
  return { token, error: null };
}
