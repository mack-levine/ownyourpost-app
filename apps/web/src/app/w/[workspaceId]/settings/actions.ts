'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';
import { PLATFORM_LABELS } from '@/lib/platforms';

const back = (workspaceId: string, notice: string): never => redirect(`/w/${workspaceId}/settings?notice=${notice}`);

export async function saveHolds(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'holds.edit');
  const blocked = form.getAll('blocked').map(String).filter((p) => p in PLATFORM_LABELS);
  const { error } = await adminClient().rpc('set_workspace_holds', {
    p_actor: userId,
    p_workspace_id: workspaceId,
    p_blocked_platforms: blocked,
    p_require_child_consent: form.get('require_child_consent') === 'on',
    p_require_owner_approval_for_changes: form.get('require_owner_approval_for_changes') === 'on',
    // Nothing in the app can rename an account yet, so there is no box for this one; keep what is stored.
    p_lock_account_names: form.get('lock_account_names') === 'on',
  });
  back(workspaceId, error ? 'failed' : 'rules');
}

export async function saveDetails(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'policy.edit');
  const { error } = await adminClient().rpc('update_workspace', {
    p_actor: userId, p_workspace_id: workspaceId,
    p_name: String(form.get('name') ?? ''), p_timezone: String(form.get('timezone') ?? ''),
  });
  if (!error) revalidatePath(`/w/${workspaceId}`, 'layout'); // the header shows the name and time zone
  back(workspaceId, !error ? 'details' : /bad_name/.test(error.message) ? 'bad_name' : /bad_timezone/.test(error.message) ? 'bad_timezone' : 'failed');
}
