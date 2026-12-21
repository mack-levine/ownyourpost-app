'use server';

import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { userClient } from '@/lib/supabase/server';
import { serverEnv } from '@/lib/env';
import { appOrigin } from '@/lib/platform-apps';
import { mayCreateAccount } from '@/lib/signups';
import { safeNext } from '@/lib/next-path';

export interface LoginState {
  status: 'idle' | 'sent' | 'invalid' | 'rate_limited' | 'error';
  email?: string;
}

// The same "sent" answer for known and unknown addresses avoids revealing who has an account.
// Supabase Auth applies its own per-address and per-IP rate limits.
export async function sendSignInLink(_prev: LoginState, form: FormData): Promise<LoginState> {
  const parsed = z.email().max(254).safeParse(String(form.get('email') ?? '').trim());
  if (!parsed.success) return { status: 'invalid', email: String(form.get('email') ?? '') };
  // Implicit flow, not PKCE: the PKCE link only works in the browser that asked for it (its cookie holds the
  // verifier), and people often open the email elsewhere. The session arrives in the link's fragment and
  // app/auth/confirm stores it.
  const env = serverEnv();
  // The page they were headed to (an app's connect screen, say) rides in the link too, so it survives the email
  // opening in another browser. Supabase accepts any return address on the Site URL's host.
  const next = safeNext(String(form.get('next') ?? ''));
  // Live deploys are preview builds aliased to the real domain, so APP_URL can be the Vercel host. The emailed
  // link has to land on the address people use (engine_config app_url), the same origin platform sign-ins return
  // to. If that setting can't be read, fall back to APP_URL (or this deployment's Vercel address).
  const origin = await appOrigin().catch(() => new URL(env.APP_URL).origin);
  const redirectTo = `${origin}/auth/confirm${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  // While sign-ups are closed (migration 0063), only an existing account or an address the operator let in gets
  // a link. The database refuses a new account anyway; asking Supabase not to make one keeps its answer clean.
  const shouldCreateUser = await mayCreateAccount(parsed.data);
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false },
  });
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { emailRedirectTo: redirectTo, shouldCreateUser },
  });
  // No account and none may be made: the same "sent" answer as everyone else, so the form never says who has an
  // account. The page tells new people about the waitlist.
  if (error && !shouldCreateUser && (error.code === 'otp_disabled' || error.code === 'signup_disabled' || error.status === 422)) {
    return { status: 'sent', email: parsed.data };
  }
  if (error) {
    console.error('sign-in link failed', error.status, error.code);
    return { status: error.code === 'over_email_send_rate_limit' ? 'rate_limited' : 'error', email: parsed.data };
  }
  return { status: 'sent', email: parsed.data };
}

export async function signOut() {
  const supabase = await userClient();
  await supabase.auth.signOut();
}
