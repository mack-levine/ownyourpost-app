import 'server-only';
import type { TodoItem } from '@/app/ui/todo';
import type { ShellBusiness } from '@/app/ui/shell';
import { can } from '@/lib/permissions';
import { userClient } from '@/lib/supabase/server';

interface Row {
  id: string; status: string; overrides: { caption?: string } | null; last_error_message: string | null; last_error_action: string | null;
  social_accounts: { platform: string; handle: string } | null;
  posts: { id: string; workspace_id: string; base_caption: string; scheduled_at: string | null; deleted_at: string | null; content_version: number; post_media: unknown[] | null } | null;
}

const ORDER: Record<string, number> = { failed: 0, at_risk: 1, awaiting_owner: 2, pending_approval: 3 };

/**
 * Everything waiting on a person, across the businesses given (row-level security already limits the read
 * to this person's own). Failures first, then what is due, oldest first.
 */
export const TODO_LIMIT = 1000;

export interface Todos { items: TodoItem[]; failed: boolean; cutShort: boolean }

export async function loadTodos(businesses: ShellBusiness[], onlyWorkspaceId?: string): Promise<Todos> {
  const supabase = await userClient();
  let q = supabase.from('post_targets')
    .select('id, status, overrides, last_error_message, last_error_action, social_accounts(platform, handle), posts!inner(id, workspace_id, base_caption, scheduled_at, deleted_at, content_version, post_media(position))')
    .in('status', ['awaiting_owner', 'failed', 'at_risk', 'pending_approval']);
  if (onlyWorkspaceId) q = q.eq('posts.workspace_id', onlyWorkspaceId);
  const { data, error } = await q.order('due_at', { ascending: true, nullsFirst: false }).limit(TODO_LIMIT);
  const byId = new Map(businesses.map((b) => [b.id, b]));
  const items: TodoItem[] = [];
  for (const r of (data ?? []) as unknown as Row[]) {
    const p = r.posts;
    const b = p ? byId.get(p.workspace_id) : undefined;
    if (!p || !b || p.deleted_at || !r.social_accounts) continue;
    if (onlyWorkspaceId && p.workspace_id !== onlyWorkspaceId) continue;
    if (r.status === 'pending_approval' && !can(b.role, 'post.approve')) continue;
    items.push({
      targetId: r.id, status: r.status, postId: p.id, workspaceId: b.id, business: b.name, color: b.color, timezone: b.timezone,
      platform: r.social_accounts.platform, handle: r.social_accounts.handle, caption: r.overrides?.caption ?? p.base_caption,
      scheduledAt: p.scheduled_at, photos: p.post_media?.length ?? 0,
      error: r.status === 'failed' || r.status === 'at_risk' ? r.last_error_message : null,
      errorAction: r.status === 'failed' || r.status === 'at_risk' ? r.last_error_action : null,
      mayPost: can(b.role, 'post.draft'), mayRetry: can(b.role, 'post.schedule_without_approval'),
      mayApprove: can(b.role, 'post.approve'), version: p.content_version, also: [],
    });
  }
  // One approval covers every account on a post, so a post waiting for approval is one line, not one per account.
  const firstOf = new Map<string, TodoItem>();
  const merged = items.filter((i) => {
    if (i.status !== 'pending_approval') return true;
    const first = firstOf.get(i.postId);
    if (!first) { firstOf.set(i.postId, i); return true; }
    first.also.push(i.platform);
    return false;
  });
  merged.sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (a.scheduledAt ?? '').localeCompare(b.scheduledAt ?? ''));
  return { items: merged, failed: !!error, cutShort: (data ?? []).length >= TODO_LIMIT };
}
