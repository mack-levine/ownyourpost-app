import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { userClient } from '@/lib/supabase/server';
import { adminClient } from '@/lib/supabase/admin';

// Saves (POST) or forgets (DELETE) this browser's push subscription for the signed-in person.
const body = z.object({
  endpoint: z.url().max(2000).refine((u) => u.startsWith('https://'), 'https only'),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

async function signedIn() {
  const { data } = await (await userClient()).auth.getUser();
  return data.user?.id ?? null;
}

export async function POST(request: NextRequest) {
  const userId = await signedIn();
  if (!userId) return NextResponse.json({ error: 'sign in first' }, { status: 401 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bad subscription' }, { status: 400 });
  const { endpoint, keys } = parsed.data;
  const { error } = await adminClient().from('push_subscriptions')
    .upsert({ user_id: userId, endpoint, p256dh: keys.p256dh, auth: keys.auth }, { onConflict: 'endpoint' });
  return error ? NextResponse.json({ error: 'not saved' }, { status: 500 }) : NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const userId = await signedIn();
  if (!userId) return NextResponse.json({ error: 'sign in first' }, { status: 401 });
  const endpoint = (await request.json().catch(() => null))?.endpoint;
  if (typeof endpoint === 'string') await adminClient().from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', userId);
  return NextResponse.json({ ok: true });
}
