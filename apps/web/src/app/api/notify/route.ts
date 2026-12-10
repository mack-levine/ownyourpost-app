import { NextResponse } from 'next/server';
import { configurePush, pushTo, type PushSub } from '@/lib/push';
import { adminClient } from '@/lib/supabase/admin';

// Sends a push to each owner, admin and editor for every open alert nobody has been told about yet
// ("time to post" reminders and failures; posts waiting for approval go to approvers only), and one follow-up for a reminder still open three hours later.
// Supabase's every-minute engine_wake() calls this when there is something to send, with the runner secret
// that only the database knows (migration 0036). Each alert is claimed before sending, so overlapping calls
// can't send it twice.
export const dynamic = 'force-dynamic';

const NOTIFY_ROLES = ['owner', 'admin', 'editor'];
const APPROVER_ROLES = ['owner', 'admin', 'approver'];
const PUSHED_CODES = ['assisted.your_turn', 'approval.needed'];
const TITLES: Record<string, string> = { 'assisted.your_turn': 'Time to post', 'approval.needed': 'Needs your approval' };

interface AlertRow { id: string; workspace_id: string; target_id: string | null; dedupe_key?: string; severity: string; code: string; message: string; action: string }

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (!configurePush()) return NextResponse.json({ sent: 0, reason: 'push not configured' });
  let sent = 0;

  // Only people who can approve hear about a post waiting for approval (decide_post, migration 0012).
  // Null when the rule can't be read: the alert is left unclaimed and tried again on the next wake.
  async function rolesFor(a: AlertRow): Promise<string[] | null> {
    if (a.code !== 'approval.needed') return NOTIFY_ROLES;
    const { data: ownerOnly, error } = await db.rpc('owner_must_approve', { p_workspace_id: a.workspace_id });
    if (error || typeof ownerOnly !== 'boolean') return null;
    return ownerOnly ? ['owner'] : APPROVER_ROLES;
  }

  // Who to tell, read before the alert is claimed: null when a lookup fails, so the alert stays unclaimed and is
  // tried again on the next wake instead of being marked sent with nobody told.
  async function devicesFor(a: AlertRow, roles: string[]): Promise<PushSub[] | null> {
    const { data: members, error } = await db.from('memberships').select('user_id').eq('workspace_id', a.workspace_id).in('role', roles);
    if (error) return null;
    const userIds = (members ?? []).map((m) => m.user_id);
    if (!userIds.length) return [];
    const { data: subs, error: subsError } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('user_id', userIds);
    return subsError ? null : ((subs ?? []) as PushSub[]);
  }

  async function send(a: AlertRow, title: string, tag: string, subs: PushSub[]) {
    if (!subs.length) return;
    // An approval alert covers the whole post, so it carries the post id in its dedupe key (migration 0047).
    const approvalPost = a.code === 'approval.needed' ? a.dedupe_key?.replace(/^approval:/, '') : undefined;
    const { data: target } = a.target_id
      ? await db.from('post_targets').select('post_id').eq('id', a.target_id).maybeSingle()
      : { data: null };
    const postId = approvalPost ?? target?.post_id;
    sent += await pushTo(subs, {
      title, tag, body: `${a.message} ${a.action}`,
      url: postId ? `/w/${a.workspace_id}/posts/${postId}` : `/w/${a.workspace_id}/posts`,
    });
  }

  // Only alerts that get a push are read, so a pile of other open alerts can't fill the 50 and hide them.
  const { data: pending, error } = await db.from('alerts')
    .select('id, workspace_id, target_id, dedupe_key, severity, code, message, action')
    .is('resolved_at', null).is('notified_at', null)
    .or(`severity.eq.red,code.in.(${PUSHED_CODES.map((c) => `"${c}"`).join(',')})`).limit(50);
  if (error) console.error('notify: could not read alerts', error.code);
  for (const a of (pending ?? []) as AlertRow[]) {
    const roles = await rolesFor(a);
    const subs = roles && await devicesFor(a, roles);
    if (!subs) continue;
    const { data: claimed } = await db.from('alerts').update({ notified_at: new Date().toISOString() })
      .eq('id', a.id).is('notified_at', null).is('resolved_at', null).select('id');
    if (!claimed?.length) continue;
    await send(a, TITLES[a.code] ?? 'A post needs you', a.id, subs);
  }

  // engine_claim_reminders() marks each due follow-up as sent and returns it, in one statement.
  const { data: reminders, error: remindError } = await db.rpc('engine_claim_reminders');
  if (remindError) console.error('notify: could not claim reminders', remindError.code);
  for (const a of (reminders ?? []) as AlertRow[]) {
    const subs = await devicesFor(a, NOTIFY_ROLES);
    if (subs) await send(a, 'Still waiting to be posted', `${a.id}-again`, subs);
  }

  return NextResponse.json({ sent });
}
