'use client';

import { createBrowserClient } from '@supabase/ssr';

// Browser-side client, used only to store the session after an email-link sign-in (app/auth/confirm).
// Session cookies it writes are the same ones server code reads.
export function browserClient() {
  return createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!);
}
