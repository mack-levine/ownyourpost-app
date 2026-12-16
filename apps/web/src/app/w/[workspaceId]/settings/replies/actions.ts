'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { beginConnection, confirmConnection, endConnection, explain, repliesOn } from '@/lib/replies/service';
import { connectionOf } from '@/lib/replies/store';

// Errors go back as words in the address (never a secret or a code). The page shows them in a notice.
const back = (workspaceId: string, q: Record<string, string>): never =>
  redirect(`/w/${workspaceId}/settings/replies?${new URLSearchParams(q).toString()}`);

export async function startConnection(workspaceId: string, form: FormData) {
  if (!repliesOn(workspaceId)) back(workspaceId, {});
  const { userId, workspace } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const origin = String(form.get('origin') ?? '').trim();
  const code = String(form.get('code') ?? '').trim();
  let problem = '';
  try {
    await beginConnection(userId, workspace, origin, code);
  } catch (e) {
    problem = explain(e);
  }
  back(workspaceId, problem ? { problem } : { notice: 'check' });
}

export async function confirmIt(workspaceId: string, connectionId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  let problem = '';
  try { await confirmConnection(userId, workspaceId, connectionId); } catch (e) { problem = explain(e); }
  back(workspaceId, problem ? { problem } : { notice: 'connected' });
}

export async function endIt(workspaceId: string, connectionId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'account.connect');
  const c = await connectionOf(workspaceId);
  if (!c || c.id !== connectionId) back(workspaceId, { problem: 'That connection is gone. Reload the page.' });
  let problem = '';
  let told = true;
  try { told = await endConnection(userId, workspaceId, connectionId); } catch (e) { problem = explain(e); }
  back(workspaceId, problem ? { problem } : { notice: told ? 'ended' : 'ended_here' });
}
