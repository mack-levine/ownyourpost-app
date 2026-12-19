import 'server-only';
import { adminClient } from '@/lib/supabase/admin';
import type { FollowUpAsk } from '@/lib/follow-up-shared';

export interface FollowUp { body: string; delay_minutes: number; enabled: boolean }
export interface FollowUpSend { target_id: string; status: 'waiting' | 'sending' | 'sent' | 'failed' | 'unknown'; due_at: string; permalink: string | null; error: string | null; reply_ids: string[] }

const PROBLEMS: Record<string, string> = {
  not_allowed: 'Only an owner or admin can set a follow-up reply, because it goes out on its own.',
  unknown_post: 'That post is no longer here.',
  already_sent: 'The follow-up has already gone out on at least one account, so its words and time can’t change. You can still turn it off for the rest.',
  bad_body: 'Write the follow-up reply, or turn it off.',
  bad_delay: 'Pick when the follow-up reply goes out.',
};

/** Saves the follow-up for a post. Returns a plain sentence when it could not. */
export async function saveFollowUp(userId: string, workspaceId: string, postId: string, ask: FollowUpAsk): Promise<string | null> {
  const { error } = await adminClient().rpc('set_follow_up', {
    p_actor: userId, p_workspace_id: workspaceId, p_post_id: postId, p_body: ask.body, p_delay_minutes: ask.delay, p_enabled: ask.enabled,
  });
  if (!error) return null;
  const code = Object.keys(PROBLEMS).find((k) => error.message.includes(k));
  return code ? PROBLEMS[code]! : 'The follow-up reply could not be saved. Try again.';
}

export async function loadFollowUp(workspaceId: string, postId: string): Promise<{ followUp: FollowUp | null; sends: FollowUpSend[] }> {
  const db = adminClient();
  const [{ data: f }, { data: s }] = await Promise.all([
    db.from('post_follow_ups').select('body, delay_minutes, enabled').eq('post_id', postId).eq('workspace_id', workspaceId).maybeSingle(),
    db.from('follow_up_sends').select('target_id, status, due_at, permalink, error, reply_ids').eq('post_id', postId).eq('workspace_id', workspaceId),
  ]);
  return { followUp: (f as FollowUp | null) ?? null, sends: (s ?? []) as FollowUpSend[] };
}
