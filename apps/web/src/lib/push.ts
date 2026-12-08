import 'server-only';
import webpush from 'web-push';
import { serverEnv } from '@/lib/env';
import { adminClient } from '@/lib/supabase/admin';

export interface PushSub { id: string; endpoint: string; p256dh: string; auth: string }
export interface PushPayload { title: string; body: string; url: string; tag: string }

/** False when the push keys aren't set (local development): callers then send nothing. */
export function configurePush(): boolean {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return false;
  webpush.setVapidDetails(serverEnv().APP_URL, publicKey, privateKey);
  return true;
}

/** Sends one alert to each device and forgets devices whose browser has unsubscribed. Returns how many got it. */
export async function pushTo(subs: PushSub[], payload: PushPayload): Promise<number> {
  const body = JSON.stringify(payload);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 3600 });
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await adminClient().from('push_subscriptions').delete().eq('id', s.id);
      else console.error('push failed', status);
    }
  }
  return sent;
}
