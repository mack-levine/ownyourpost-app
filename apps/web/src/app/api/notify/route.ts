import { NextResponse } from 'next/server';
import { configurePush, pushTo, type PushSub } from '@/lib/push';
import { adminClient } from '@/lib/supabase/admin';

// Sends a push to each owner, admin and editor for every open alert nobody has been told about yet
// ("time to post" reminders and failures), and one follow-up for a reminder still open three hours later.
// Supabase's every-minute engine_wake() calls this when there is something to send, with the runner secret
// that only the database knows (migration 0036). Each alert is claimed before sending, so overlapping calls
// can't send it twice.
export const dynamic = 'force-dynamic';

const NOTIFY_ROLES = ['owner', 'admin', 'editor'];

interface AlertRow { id: string; workspace_id: string; target_id: string | null; severity: string; code: string; message: string; action: string }

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (!configurePush()) return NextResponse.json({ sent: 0, reason: 'push not configured' });
  let sent = 0;

  async function send(a: AlertRow, title: string, tag: string) {
    const { data: members } = await db.from('memberships').select('user_id').eq('workspace_id', a.workspace_id).in('role', NOTIFY_ROLES);
    const userIds = (members ?? []).map((m) => m.user_id);
    if (!userIds.length) return;
    const { data: subs } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('user_id', userIds);
    const { data: target } = a.target_id
      ? await db.from('post_targets').select('post_id').eq('id', a.target_id).maybeSingle()
      : { data: null };
    sent += await pushTo((subs ?? []) as PushSub[], {
      title, tag, body: `${a.message} ${a.action}`,
      url: target?.post_id ? `/w/${a.workspace_id}/posts/${target.post_id}` : `/w/${a.workspace_id}/posts`,
    });
  }

  const { data: pending, error } = await db.from('alerts')
    .select('id, workspace_id, target_id, severity, code, message, action')
    .is('resolved_at', null).is('notified_at', null).limit(50);
  if (error) console.error('notify: could not read alerts', error.code);
  for (const a of ((pending ?? []) as AlertRow[]).filter((x) => x.severity === 'red' || x.code === 'assisted.your_turn')) {
    const { data: claimed } = await db.from('alerts').update({ notified_at: new Date().toISOString() })
      .eq('id', a.id).is('notified_at', null).select('id');
    if (!claimed?.length) continue;
    await send(a, a.code === 'assisted.your_turn' ? 'Time to post' : 'A post needs you', a.id);
  }

  // engine_claim_reminders() marks each due follow-up as sent and returns it, in one statement.
  const { data: reminders, error: remindError } = await db.rpc('engine_claim_reminders');
  if (remindError) console.error('notify: could not claim reminders', remindError.code);
  for (const a of (reminders ?? []) as AlertRow[]) await send(a, 'Still waiting to be posted', `${a.id}-again`);

  return NextResponse.json({ sent });
}
