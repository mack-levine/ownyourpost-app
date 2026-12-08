import { targetPriority } from './limiter';
import type { EngineTarget } from './types';

type Required = 'id' | 'postId' | 'workspaceId' | 'accountId' | 'caption' | 'postType' | 'scheduledAt';

/** A scheduled target with every engine field at its starting value. */
export function newTarget(p: Pick<EngineTarget, Required> & Partial<EngineTarget>): EngineTarget {
  const scheduledBy = p.scheduledBy ?? 'user';
  const timeSensitive = p.timeSensitive ?? false;
  return {
    status: 'scheduled', overrides: {}, disclosure: {}, media: [],
    dueAt: p.scheduledAt, scheduledBy, timeSensitive, priority: targetPriority({ scheduledBy, timeSensitive }),
    generation: 0, attemptCount: 0, failures: 0, rerenders: 0, firstAttemptAt: null, attemptStartedAt: null, retryDeadline: null,
    leaseUntil: null, claimToken: null, nextCheckAt: null, checkDeadline: null, pollCount: 0,
    platformPostId: null, permalink: null, confirmation: null, publishedAt: null, lastError: null, alertedAt: null, preflightAt: null,
    quotaMoves: 0, jobSeq: 0, jobDueAt: null, jobRunId: null,
    ...p,
  };
}
