'use server';

import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { userClient } from '@/lib/supabase/server';
import { serverEnv } from '@/lib/env';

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
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false },
  });
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { emailRedirectTo: `${env.APP_URL}/auth/confirm`, shouldCreateUser: true },
  });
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
