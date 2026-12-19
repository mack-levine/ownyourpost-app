'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { saveFollowUp } from '@/lib/follow-up';
import { readFollowUp } from '@/lib/follow-up-shared';

const back = (workspaceId: string, postId: string, q: Record<string, string>): never =>
  redirect(`/w/${workspaceId}/posts/${postId}?${new URLSearchParams(q).toString()}#follow-up`);

/** Turns a post's follow-up reply on or off, or changes it. Owners and admins only: it goes out on its own. */
export async function setFollowUp(workspaceId: string, postId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.schedule_without_approval');
  const errors: string[] = [];
  const ask = readFollowUp(form, errors);
  if (!ask) back(workspaceId, postId, { follow_up_problem: 'This page is out of date. Refresh it and try again.' });
  if (errors.length) back(workspaceId, postId, { follow_up_problem: errors.join(' ') });
  const problem = await saveFollowUp(userId, workspaceId, postId, ask!);
  back(workspaceId, postId, problem ? { follow_up_problem: problem } : { follow_up_notice: ask!.enabled ? 'saved' : 'off' });
}
