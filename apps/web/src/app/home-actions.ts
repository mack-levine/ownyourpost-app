'use server';

import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { STALE_HOURS } from '@/lib/status';
import { adminClient } from '@/lib/supabase/admin';

/**
 * Clears reminders nobody acted on: every "your turn to post" more than two days late, in every business
 * where this person may write posts. Each one is cancelled for its account and kept in the record as skipped.
 * The database picks, checks and cancels each reminder in one step (skip_stale_reminders), so one that was
 * rescheduled or marked posted a moment ago is left alone.
 */
export async function skipOldReminders() {
  const { user } = await requireUser();
  const { data, error } = await adminClient().rpc('skip_stale_reminders', { p_actor: user.id, p_older_than: `${STALE_HOURS} hours` });
  redirect(!error && typeof data === 'number' && data > 0 ? '/?notice=skipped_old' : '/?notice=failed');
}
