import { NextResponse } from 'next/server';
import { safePost } from '@/lib/safe-fetch';
import { hasTokenKey, open, tokenKey } from '@/lib/token-box';
import { adminClient } from '@/lib/supabase/admin';
import { deliverDue, secretBinding } from '@/lib/webhook-delivery';

// Sends the webhook deliveries that are due (migration 0042). Supabase's every-minute webhook_wake() calls this
// with the runner secret only the database knows. Every request goes out through safe-fetch: https only, every
// resolved address public, no redirects, 10 seconds, the answer cut off at 64 KB.
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(request: Request) {
  const db = adminClient();
  const { data: allowed } = await db.rpc('engine_runner_secret_ok', { p_secret: request.headers.get('x-sentstamp-runner') ?? '' });
  if (allowed !== true) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (!hasTokenKey()) return NextResponse.json({ sent: 0, reason: 'no token key' });
  const key = tokenKey();
  try {
    const result = await deliverDue({
      rpc: (fn, args) => db.rpc(fn, args),
      openSecret: (sealed, endpointId) => open(key, sealed, secretBinding(endpointId)),
      post: (url, body, headers, beforeSend) => safePost(url, { body, headers, maxBytes: 64 * 1024, deadline: Date.now() + 10_000, beforeSend }),
    });
    return NextResponse.json(result);
  } catch (e) {
    console.error('webhooks: could not claim deliveries', e instanceof Error ? e.message : 'unknown');
    return NextResponse.json({ error: 'could not send' }, { status: 500 });
  }
}
