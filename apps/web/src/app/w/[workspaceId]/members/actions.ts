'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireWorkspaceAction } from '@/lib/auth';
import { ASSIGNABLE_ROLES, canAssignRole, isRole } from '@/lib/permissions';
import { adminClient } from '@/lib/supabase/admin';

const back = (ws: string, notice: string) => redirect(`/w/${ws}/members?notice=${notice}`);

export async function addMember(workspaceId: string, form: FormData) {
  const { userId, role } = await requireWorkspaceAction(workspaceId, 'members.manage');
  const email = z.email().safeParse(String(form.get('email') ?? '').trim().toLowerCase());
  const target = form.get('role');
  if (!email.success) return back(workspaceId, 'email');
  if (!isRole(target) || !ASSIGNABLE_ROLES.includes(target)) return back(workspaceId, 'failed');
  if (!canAssignRole(role, target)) return back(workspaceId, 'role');

  const admin = adminClient();
  const { data: memberId } = await admin.rpc('find_user_id_by_email', { p_email: email.data });
  if (!memberId) return back(workspaceId, 'unknown');

  const { data: existing } = await admin.from('memberships').select('role').eq('workspace_id', workspaceId).eq('user_id', memberId).maybeSingle();
  if (existing && isRole(existing.role) && !canAssignRole(role, existing.role)) return back(workspaceId, 'role');

  const { error } = await admin.rpc('set_member_role', { p_actor: userId, p_workspace_id: workspaceId, p_user_id: memberId, p_role: target });
  if (error) return back(workspaceId, error.message.includes('last_owner') ? 'last_owner' : 'failed');
  back(workspaceId, 'added');
}

export async function removeMember(workspaceId: string, memberId: string) {
  const { userId, role } = await requireWorkspaceAction(workspaceId, 'members.manage');
  const admin = adminClient();
  const { data: existing } = await admin.from('memberships').select('role').eq('workspace_id', workspaceId).eq('user_id', memberId).maybeSingle();
  if (!existing || !isRole(existing.role)) return back(workspaceId, 'failed');
  if (!canAssignRole(role, existing.role)) return back(workspaceId, 'role');
  const { error } = await admin.rpc('remove_member', { p_actor: userId, p_workspace_id: workspaceId, p_user_id: memberId });
  if (error) return back(workspaceId, error.message.includes('last_owner') ? 'last_owner' : 'failed');
  back(workspaceId, 'removed');
}
