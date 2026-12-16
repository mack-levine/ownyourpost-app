import 'server-only';
import { practiceMode } from '@/lib/dev/fixture-client';
import { adminClient } from '@/lib/supabase/admin';

// Whether new accounts may be made here (migration 0063). The database enforces it on auth.users; these only
// decide what the pages show. Any failure to read the setting counts as closed for showing the waitlist, which
// is the safe side: an existing account still signs in either way.

/** True while engine_config 'signups' is 'waitlist'. */
export async function signupsClosed(): Promise<boolean> {
  if (practiceMode()) return false;
  try {
    const { data, error } = await adminClient().rpc('signups_closed');
    if (error) return true;
    return data === true;
  } catch {
    return true;
  }
}

/** True when this address may make a new account: sign-ups are open, or the operator let it in. */
export async function mayCreateAccount(email: string): Promise<boolean> {
  if (practiceMode()) return true;
  const { data, error } = await adminClient().rpc('may_create_account', { p_email: email });
  return !error && data === true;
}
