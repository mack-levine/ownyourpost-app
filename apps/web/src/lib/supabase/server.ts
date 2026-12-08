import 'server-only';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { fixtureClient, practiceMode } from '@/lib/dev/fixture-client';
import { publicEnv } from '@/lib/env';

// Acts as the signed-in user. Row-level security decides what it can read.
export async function userClient() {
  if (practiceMode()) return fixtureClient() as never;
  const env = publicEnv();
  const store = await cookies();
  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (toSet) => {
        // Server components cannot set cookies; proxy.ts refreshes the session instead.
        try {
          for (const c of toSet) store.set(c.name, c.value, c.options);
        } catch {
          /* read-only context */
        }
      },
    },
  });
}
