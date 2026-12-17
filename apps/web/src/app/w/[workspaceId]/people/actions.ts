'use server';

import { cleanHandle, TAG_PLATFORMS, type TagPlatform } from '@sentstamp/connectors/tags';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const back = (ws: string, notice: string, extra = ''): never => redirect(`/w/${ws}/people?notice=${notice}${extra}`);

/** Adds a person (no id) or changes one: a name and a handle for each platform. */
export async function savePerson(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const id = String(form.get('id') ?? '');
  const name = String(form.get('name') ?? '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60 || /[[\]\n\r]/.test(name)) return back(workspaceId, 'name');
  const handles: Record<string, string> = {};
  for (const platform of Object.keys(TAG_PLATFORMS) as TagPlatform[]) {
    const h = cleanHandle(platform, String(form.get(`handle_${platform}`) ?? ''));
    if (h === null) return back(workspaceId, 'handle', `&platform=${platform}`);
    if (h) handles[platform] = h;
  }
  const { error } = await adminClient().rpc('save_person', {
    p_actor: userId, p_workspace_id: workspaceId, p_id: UUID.test(id) ? id : null, p_name: name, p_handles: handles,
  });
  if (error) return back(workspaceId, /person_exists/.test(error.message) ? 'exists' : 'failed');
  back(workspaceId, 'saved');
}

export async function deletePerson(workspaceId: string, personId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(personId)) return back(workspaceId, 'failed');
  const { error } = await adminClient().rpc('delete_person', { p_actor: userId, p_workspace_id: workspaceId, p_id: personId });
  if (error) return back(workspaceId, 'failed');
  back(workspaceId, 'deleted');
}
