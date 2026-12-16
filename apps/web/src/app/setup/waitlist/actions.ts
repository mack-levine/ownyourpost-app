'use server';

import { notFound, redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { isOperator } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';

const back = (notice: string): never => redirect(`/setup/waitlist?notice=${notice}`);

async function requireOperator() {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  return user.id;
}

// Lets one address make an account while sign-ups are closed (migration 0063 allow_signup). They then sign in
// at /login like anyone else, and can be added to a business on its Members page.
export async function letIn(form: FormData) {
  const actor = await requireOperator();
  const email = String(form.get('email') ?? '').trim();
  const { error } = await adminClient().rpc('allow_signup', { p_actor: actor, p_email: email });
  if (error) back(error.message.includes('bad_email') ? 'bad_email' : 'failed');
  back('let_in');
}

// Opens or closes sign-up for everyone. Closed is engine_config 'signups' = 'waitlist'; open removes the row.
export async function setSignups(open: boolean) {
  await requireOperator();
  const admin = adminClient();
  const { error } = open
    ? await admin.from('engine_config').delete().eq('key', 'signups')
    : await admin.from('engine_config').upsert({ key: 'signups', value: 'waitlist' });
  back(error ? 'failed' : open ? 'opened' : 'closed');
}
