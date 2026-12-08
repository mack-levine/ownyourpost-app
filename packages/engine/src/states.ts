// The one module that decides which target status changes are allowed. Spec: docs/spec/connectors.md.
// The SQL function engine_update_target enforces the same table; states.test.ts checks they match.

export const TARGET_STATUSES = [
  'draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk', 'publishing',
  'outcome_unknown', 'platform_processing', 'published', 'failed', 'cancelled',
] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

export const POST_STATUSES = [
  'draft', 'pending_approval', 'approved', 'scheduled', 'publishing',
  'partially_published', 'published', 'failed', 'cancelled',
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const TRANSITIONS: Readonly<Record<TargetStatus, readonly TargetStatus[]>> = {
  draft: ['pending_approval', 'scheduled', 'cancelled'],
  pending_approval: ['approved', 'draft', 'cancelled'],
  approved: ['scheduled', 'draft', 'cancelled'],
  scheduled: ['at_risk', 'awaiting_owner', 'publishing', 'draft', 'cancelled'],
  // Assisted accounts: the owner posts by hand, then marks it posted (or moves or drops it).
  awaiting_owner: ['published', 'scheduled', 'draft', 'cancelled'],
  at_risk: ['scheduled', 'draft', 'cancelled'],
  publishing: ['published', 'platform_processing', 'outcome_unknown', 'scheduled', 'failed'],
  platform_processing: ['published', 'failed', 'outcome_unknown', 'scheduled'],
  // failed only for a platform Own Your Post cannot search (TikTok): a person checks instead of a second send.
  outcome_unknown: ['published', 'platform_processing', 'scheduled', 'failed'],
  published: [],
  failed: ['scheduled', 'cancelled'],
  cancelled: [],
};

export class IllegalTransition extends Error {
  constructor(readonly from: TargetStatus, readonly to: TargetStatus) {
    super(`A target cannot go from ${from} to ${to}`);
    this.name = 'IllegalTransition';
  }
}

export function canTransition(from: TargetStatus, to: TargetStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: TargetStatus, to: TargetStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransition(from, to);
}

/** Every allowed (from, to) pair, for the SQL parity check and the docs. */
export function transitionPairs(): [TargetStatus, TargetStatus][] {
  return TARGET_STATUSES.flatMap((from) => TRANSITIONS[from].map((to) => [from, to] as [TargetStatus, TargetStatus]));
}

const IN_FLIGHT: readonly TargetStatus[] = ['publishing', 'awaiting_owner', 'outcome_unknown', 'platform_processing'];
const WAITING: readonly TargetStatus[] = ['scheduled', 'at_risk'];

/** A post's status is derived from its targets. Cancelled targets are ignored unless all are cancelled. */
export function derivePostStatus(targets: readonly TargetStatus[]): PostStatus {
  if (targets.length === 0) return 'draft';
  const live = targets.filter((s) => s !== 'cancelled');
  if (live.length === 0) return 'cancelled';
  const has = (set: readonly TargetStatus[]) => live.some((s) => set.includes(s));
  if (has(IN_FLIGHT)) return 'publishing';
  if (live.some((s) => s === 'published')) {
    if (has(WAITING)) return 'publishing';
    if (live.some((s) => s === 'failed')) return 'partially_published';
    if (live.every((s) => s === 'published')) return 'published';
    return 'partially_published';
  }
  if (live.some((s) => s === 'failed')) return 'failed';
  if (has(WAITING)) return 'scheduled';
  if (live.some((s) => s === 'approved')) return 'approved';
  if (live.some((s) => s === 'pending_approval')) return 'pending_approval';
  return 'draft';
}
