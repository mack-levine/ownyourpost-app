import 'server-only';
import type { TaggedPerson } from '@sentstamp/connectors/tags';
import { adminClient } from '@/lib/supabase/admin';

export interface Person extends TaggedPerson { id: string; handles: Record<string, string> }

/** The business's People list (migration 0071), by name. Call only after lib/auth.ts has checked the person may see it. */
export async function loadPeople(workspaceId: string): Promise<Person[]> {
  try {
    const { data, error } = await adminClient().from('people').select('id, name, handles').eq('workspace_id', workspaceId).order('name');
    if (error) return [];
    return ((data ?? []) as { id: string; name: string; handles: Record<string, string> | null }[])
      .map((p) => ({ id: p.id, name: p.name, handles: p.handles ?? {} }));
  } catch {
    // No list (practice mode, or the table isn't there yet): tags go out as plain names.
    return [];
  }
}
