import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { fixtureClient, practiceMode } from '@/lib/dev/fixture-client';
import { serverEnv } from '@/lib/env';

// Service role: bypasses row-level security. Call only after lib/auth.ts has checked permission.
export function adminClient() {
  if (practiceMode()) return fixtureClient() as never;
  const env = serverEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
