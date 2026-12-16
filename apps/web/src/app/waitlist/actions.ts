'use server';

import { headers } from 'next/headers';
import { after } from 'next/server';
import { z } from 'zod';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { configurePush, pushTo, type PushSub } from '@/lib/push';
import { adminClient } from '@/lib/supabase/admin';

export interface WaitlistState {
  status: 'idle' | 'added' | 'invalid' | 'busy' | 'error';
  errors?: Record<string, string | undefined>;
  values?: { name: string; email: string; businesses: string; platforms: string[] };
}

const PLATFORMS = Object.keys(PLATFORM_LABELS);

const schema = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(100, 'Keep it under 100 characters.'),
  email: z.email('Enter a full email address, like name@example.com.').max(254),
  businesses: z.string().trim().max(500, 'Keep it under 500 characters.'),
  platforms: z.array(z.enum(PLATFORMS as [string, ...string[]])).max(20),
});

// Adds a person to the waitlist (migration 0063). Someone already on it gets the same thank-you, so the form
// never says who signed up. The hidden "company" field is empty for people; a bot that fills it is thanked and dropped.
export async function joinWaitlist(_prev: WaitlistState, form: FormData): Promise<WaitlistState> {
  const values = {
    name: String(form.get('name') ?? ''),
    email: String(form.get('email') ?? '').trim(),
    businesses: String(form.get('businesses') ?? ''),
    platforms: form.getAll('platform').map(String),
  };
  if (String(form.get('company') ?? '') !== '') return { status: 'added' };
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const errors: Record<string, string | undefined> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { status: 'invalid', errors, values };
  }
  // Per-visitor limit (5 an hour) before the shared 60-an-hour one, so one caller cannot use up the shared quota.
  // shortcut: one bucket row per address in engine buckets; prune them if the waitlist ever sees heavy traffic.
  const ip = ((await headers()).get('x-forwarded-for') ?? '').split(',')[0]!.trim() || 'unknown';
  const take = await adminClient().rpc('engine_take_tokens', {
    p_rules: [{ key: `waitlist:ip:${ip}`, capacity: 5, refillPerMs: 5 / 3_600_000 }],
  });
  if (take.error) {
    console.error('waitlist limit failed', take.error.code);
    return { status: 'error', values };
  }
  if ((take.data as { ok?: boolean } | null)?.ok !== true) return { status: 'busy', values };
  const { data, error } = await adminClient().rpc('join_waitlist', {
    p_name: parsed.data.name,
    p_email: parsed.data.email,
    p_platforms: parsed.data.platforms,
    p_businesses: parsed.data.businesses,
  });
  if (error) {
    console.error('join_waitlist failed', error.code);
    return { status: 'error', values };
  }
  if (data === 'busy') return { status: 'busy', values };
  if (data === 'added') after(() => tellOperators(parsed.data.name));
  return { status: 'added' };
}

// A phone or browser alert to whoever runs this site, on each device where they turned alerts on. Best effort:
// the entry is saved either way, and the list is on /setup/waitlist.
async function tellOperators(name: string) {
  try {
    if (!configurePush()) return;
    const admin = adminClient();
    const { data: cfg } = await admin.from('engine_config').select('value').eq('key', 'operators').maybeSingle();
    const ids = String(cfg?.value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return;
    const { data: subs } = await admin.from('push_subscriptions').select('id, endpoint, p256dh, auth').in('user_id', ids);
    await pushTo((subs ?? []) as PushSub[], {
      title: 'New on the waitlist',
      body: `${name.slice(0, 60)} joined the waitlist.`,
      url: '/setup/waitlist',
      tag: 'waitlist',
    });
  } catch (e) {
    console.error('waitlist alert failed', (e as Error).message);
  }
}
