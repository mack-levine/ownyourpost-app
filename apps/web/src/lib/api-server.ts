import 'server-only';
import type { ApiDeps } from '@/lib/api-v1';
import { mediaStore } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';

// The real database and storage for the public API's handlers (lib/api-v1.ts). The service role is right
// here because every database function the API calls checks the key itself.
export function apiDeps(withStore = false): ApiDeps {
  const db = adminClient();
  return {
    rpc: (fn, args) => db.rpc(fn, args),
    ...(withStore ? { store: mediaStore() } : {}),
  };
}
