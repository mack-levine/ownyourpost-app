import { NextResponse } from 'next/server';
import { configurePush, pushTo, type PushSub } from '@/lib/push';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';

// "Send a test alert": pushes one notification to the signed-in person's own devices, so they can see
// alerts working before a real post depends on them.
export async function POST() {
  const { data } = await (await userClient()).auth.getUser();
  if (!data.user) return NextResponse.json({ error: 'sign in first' }, { status: 401 });
  if (!configurePush()) return NextResponse.json({ error: 'push not configured' }, { status: 503 });
  const { data: subs } = await adminClient().from('push_subscriptions').select('id, endpoint, p256dh, auth').eq('user_id', data.user.id);
  const sent = await pushTo((subs ?? []) as PushSub[], {
    title: 'Test alert from Own Your Post', body: 'Alerts work on this device.', url: '/', tag: `test-${Date.now()}`,
  });
  return NextResponse.json({ sent, devices: subs?.length ?? 0 });
}
