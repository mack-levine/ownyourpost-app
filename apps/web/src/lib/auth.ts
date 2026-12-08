import 'server-only';
import { notFound, redirect } from 'next/navigation';
import { notWebSignIn } from '@/lib/app-token';
import { practiceMode } from '@/lib/dev/fixture-client';
import { userClient } from '@/lib/supabase/server';
import { can, isRole, type Action, type Role } from '@/lib/permissions';

export async function requireUser() {
  const supabase = await userClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/login');
  // A token issued to an OAuth app is for /mcp only, never a web sign-in (lib/app-token.ts, migration 0046).
  if (!practiceMode() && notWebSignIn((await supabase.auth.getSession()).data.session?.access_token)) redirect('/login');
  return { supabase, user: data.user };
}

export interface WorkspaceAccess {
  userId: string;
  workspace: { id: string; org_id: string; name: string; timezone: string };
  role: Role;
}

export class PermissionError extends Error {}

// Loads the caller's role through RLS, then checks the action. A workspace the caller
// cannot see returns 404, so its existence is not revealed.
export async function requireWorkspaceAction(workspaceId: string, action: Action): Promise<WorkspaceAccess> {
  const { supabase, user } = await requireUser();
  const [{ data: ws }, { data: m }] = await Promise.all([
    supabase.from('workspaces').select('id, org_id, name, timezone').eq('id', workspaceId).maybeSingle(),
    supabase.from('memberships').select('role').eq('workspace_id', workspaceId).eq('user_id', user.id).maybeSingle(),
  ]);
  const role = isRole(m?.role) ? m.role : null;
  if (!ws || !role || !can(role, 'workspace.read')) notFound();
  if (!can(role, action)) throw new PermissionError('You do not have permission to do that in this business.');
  return { userId: user.id, workspace: ws, role };
}
