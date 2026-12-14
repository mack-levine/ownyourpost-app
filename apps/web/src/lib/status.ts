// Owner-facing words and colors for target states (docs/spec/product.md, "Post and target states").
export type Tone = 'grey' | 'blue' | 'amber' | 'green' | 'red';

export const TARGET_LABELS: Record<string, { text: string; tone: Tone }> = {
  draft: { text: 'Draft', tone: 'grey' },
  pending_approval: { text: 'Waiting for approval', tone: 'grey' },
  approved: { text: 'Approved', tone: 'grey' },
  scheduled: { text: 'Scheduled', tone: 'blue' },
  awaiting_owner: { text: 'Your turn to post', tone: 'amber' },
  at_risk: { text: 'Needs a look', tone: 'amber' },
  publishing: { text: 'Posting', tone: 'amber' },
  outcome_unknown: { text: 'Checking', tone: 'amber' },
  platform_processing: { text: 'Processing', tone: 'amber' },
  published: { text: 'Posted', tone: 'green' },
  failed: { text: "Didn't go out", tone: 'red' },
  cancelled: { text: 'Cancelled', tone: 'grey' },
};

export const labelFor = (status: string) => TARGET_LABELS[status] ?? { text: status, tone: 'grey' as Tone };

/** An account handed to the platform's own scheduler: cancelled here (no reminder) but still planned. */
export const isInApp = (t: { status: string; scheduled_in_app?: string | null }) => t.status === 'cancelled' && !!t.scheduled_in_app;

/**
 * Like labelFor, but an account scheduled in the platform's own app says where it will post from, and a
 * scheduled post the owner chose to post themselves (by_hand_at, migration 0053) says so, and so does a post
 * taken down from its platform (removed_at, migration 0057).
 */
export const targetLabel = (t: { status: string; scheduled_in_app?: string | null; by_hand_at?: string | null; removed_at?: string | null }): { text: string; tone: Tone | 'inapp' } =>
  isInApp(t) ? { text: `Scheduled in ${t.scheduled_in_app}`, tone: 'inapp' }
  : t.status === 'published' && t.removed_at ? { text: 'Removed', tone: 'grey' }
  : t.status === 'scheduled' && t.by_hand_at ? { text: 'You post it', tone: 'blue' }
  : labelFor(t.status);

/** States the owner can still cancel from the post page. */
export const CANCELLABLE = new Set(['draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk', 'failed']);

/**
 * States where the words, the time, the accounts and the photos can still be changed (update_post and
 * revise_post). "Needs a look" is one of them since migration 0020: editing is how its problem gets fixed.
 */
export const EDITABLE = new Set(['draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk']);

/** Owner-facing words for a step in a post's history. */
export const historyLine = (from: string | null, to: string) =>
  from ? `${labelFor(from).text} → ${labelFor(to).text}` : labelFor(to).text;

export function formatInZone(iso: string, tz: string, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(new Date(iso));
}

/** A reminder nobody acted on for this long can be cleared in one go from the home page. */
export const STALE_HOURS = 48;
