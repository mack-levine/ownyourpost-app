'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { offerFromForm } from '@/lib/replies/offer-form';
import { explain, provision, refresh, repliesOn, saveLinkOffer, setOfferStatus } from '@/lib/replies/service';
import { campaignById } from '@/lib/replies/store';

// Every outcome goes back to the post's Replies card as plain words (never a secret).
const back = (workspaceId: string, postId: string, q: Record<string, string>): never =>
  redirect(`/w/${workspaceId}/posts/${postId}?${new URLSearchParams(q).toString()}#replies`);

export async function saveOffer(workspaceId: string, postId: string, targetId: string, form: FormData) {
  if (!repliesOn(workspaceId)) back(workspaceId, postId, {});
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const { offer, problems } = offerFromForm(form);
  if (problems.length) back(workspaceId, postId, { replies_problem: problems.join(' ') });
  let q: Record<string, string>;
  try {
    const r = await saveLinkOffer(userId, workspaceId, targetId, offer);
    q = r.linked ? { replies_notice: 'linked' } : { replies_problem: `Saved, but the link isn’t ready: ${r.error} Press “Get the link” to try again.` };
  } catch (e) {
    q = { replies_problem: explain(e) };
  }
  back(workspaceId, postId, q);
}

export async function getLink(workspaceId: string, postId: string, campaignId: string) {
  await requireWorkspaceAction(workspaceId, 'post.draft');
  const c = await campaignById(workspaceId, campaignId);
  if (!c) back(workspaceId, postId, { replies_problem: 'That offer is gone. Reload the page.' });
  const r = await provision(workspaceId, c!);
  back(workspaceId, postId, r.linked ? { replies_notice: 'linked' } : { replies_problem: r.error ?? 'Not ready yet.' });
}

export async function refreshOffer(workspaceId: string, postId: string, campaignId: string) {
  await requireWorkspaceAction(workspaceId, 'workspace.read');
  const c = await campaignById(workspaceId, campaignId);
  if (c) {
    const after = await refresh(workspaceId, c, true);
    if (after.summary_error) back(workspaceId, postId, { replies_problem: after.summary_error });
  }
  back(workspaceId, postId, { replies_notice: 'refreshed' });
}

export async function changeOffer(workspaceId: string, postId: string, campaignId: string, status: 'active' | 'paused' | 'archived') {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const c = await campaignById(workspaceId, campaignId);
  if (!c) back(workspaceId, postId, { replies_problem: 'That offer is gone. Reload the page.' });
  let q: Record<string, string>;
  try {
    const { warning } = await setOfferStatus(userId, workspaceId, c!, status);
    q = warning ? { replies_problem: warning } : { replies_notice: status };
  } catch (e) {
    q = { replies_problem: explain(e) };
  }
  back(workspaceId, postId, q);
}
