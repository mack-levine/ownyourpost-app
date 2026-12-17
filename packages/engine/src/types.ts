// What the publishing engine needs from the database, the job queue and the notifier.
// Times are epoch milliseconds from the database clock; a worker's own clock is never trusted.
import type { ErrorClass, Platform, PostType, Rendition } from '@sentstamp/connectors';
import type { BucketRule } from './limiter';
import type { TargetStatus } from './states';

export type ActorKind = 'user' | 'agent' | 'system' | 'api_key';
export interface Actor { kind: ActorKind; id?: string | null }
export const SYSTEM: Actor = { kind: 'system', id: null };

export interface TargetError {
  class: ErrorClass;
  code: string;
  message: string;        // plain sentence for the owner
  action: string;         // the one fix
  affectsAccount: boolean;
}

export interface EngineTarget {
  id: string;
  postId: string;
  workspaceId: string;
  accountId: string;
  status: TargetStatus;

  // content, as resolved for this target
  caption: string;
  postType: PostType;
  overrides: Record<string, unknown>;
  disclosure: Record<string, boolean>;
  media: Rendition[];

  // timing
  scheduledAt: number;     // the slot the owner picked
  dueAt: number;           // when to act next while scheduled (retries and quota moves change it)
  scheduledBy: ActorKind;
  timeSensitive: boolean;
  priority: number;

  // attempts
  generation: number;      // part of the idempotency key; bumps only after proving no post went up
  attemptCount: number;    // claims, across generations
  failures: number;        // retryable failures since the last owner retry; drives backoff
  rerenders: number;
  firstAttemptAt: number | null;
  attemptStartedAt: number | null;
  retryDeadline: number | null;
  leaseUntil: number | null;
  claimToken: string | null;

  // checks after an uncertain or async publish
  nextCheckAt: number | null;
  checkDeadline: number | null;
  pollCount: number;

  // outcome
  platformPostId: string | null;
  permalink: string | null;
  confirmation: 'read_back' | 'accepted_only' | 'owner_marked' | null;
  publishedAt: number | null;
  lastError: TargetError | null;
  alertedAt: number | null;
  preflightAt: number | null;
  quotaMoves: number;

  // the job that should run it
  jobSeq: number;
  jobDueAt: number | null;
  jobRunId: string | null;

  /** The owner chose "Post it yourself" (migration 0053): handled like a hand-posted account, never sent. */
  byHand?: boolean;
}

/** Fields the engine may change besides status. */
export type TargetPatch = Partial<Omit<EngineTarget, 'id' | 'postId' | 'workspaceId' | 'accountId' | 'status' | 'byHand'>>;

export interface EngineAccount {
  id: string;
  workspaceId: string;
  workspaceName: string;
  platform: Platform;
  handle: string;
  status: 'active' | 'needs_reauth' | 'limited' | 'revoked';
  tokenExpiresAt: number | null;
  /** 'assisted': the owner posts by hand when reminded (no API access, e.g. X without credits). Default 'auto'. */
  publishMode?: 'auto' | 'assisted';
  /** This account's own caption limit (X Premium, a Mastodon server's setting); null for the platform default. */
  captionMax?: number | null;
  /** Handles of the business's tagged people on this account's platform, by name key (tagKey). @[Name] in the words becomes one. */
  tags?: Record<string, string> | null;
}

/** The words one attempt sent: the caption, or a thread's parts, as they went out. */
export interface SentWords { generation: number; caption: string; parts?: string[] }

/** One part of a thread that went out. */
export interface ThreadPart { id: string; permalink?: string }

export interface Expect {
  status: TargetStatus;
  claimToken?: string | null;
  generation?: number;
}

export interface TargetFilter {
  statuses?: TargetStatus[];
  accountId?: string;
  dueBefore?: number;            // dueAt <= value
  leaseExpiredBefore?: number;   // leaseUntil < value
  checkDueBefore?: number;       // nextCheckAt <= value
  unalerted?: boolean;           // alertedAt is null
  limit?: number;
}

export interface AttemptRecord {
  targetId: string;
  generation: number;
  idempotencyKey: string;
  startedAt: number;
  durationMs: number;
  ok: boolean;
  platformPostId?: string | null;
  errorCode?: string | null;
  errorClass?: ErrorClass | null;
}

export type AlertSeverity = 'red' | 'amber' | 'info';

export interface AlertInput {
  workspaceId: string;
  accountId: string | null;
  targetId: string | null;
  dedupeKey: string;             // one open alert per key; reopening updates it
  severity: AlertSeverity;
  code: string;
  message: string;
  action: string;
}

export interface Alert extends AlertInput {
  id: string;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  notifiedAt: number | null;
}

export interface EngineStore {
  now(): Promise<number>;
  getTarget(id: string): Promise<EngineTarget | null>;
  getAccount(id: string): Promise<EngineAccount | null>;
  listTargets(filter: TargetFilter): Promise<EngineTarget[]>;
  /**
   * Compare-and-set: applies only if the target still matches `expect`. `to` null keeps the status.
   * A status change is checked against the state machine and logged with the reason and actor.
   * Returns the updated target, or null if it no longer matched.
   */
  update(id: string, expect: Expect, to: TargetStatus | null, patch: TargetPatch, reason: string, actor: Actor): Promise<EngineTarget | null>;
  /** scheduled -> publishing if the generation matches and it is due by the database clock. */
  claim(id: string, generation: number, claimToken: string, leaseMs: number): Promise<EngineTarget | null>;
  recordAttempt(a: AttemptRecord): Promise<void>;
  /**
   * Records which parts of a thread are out (overrides.threadPosted), only while this generation's attempt is
   * publishing or being checked. False when the target moved on.
   */
  saveThreadProgress(id: string, generation: number, posted: ThreadPart[]): Promise<boolean>;
  /** Records the words this attempt sends (tags resolved), as overrides.sentWords, so a lost answer is searched for by
   *  what went out even if a tagged person's handle changes meanwhile. False if the attempt moved on. */
  saveSentWords(id: string, generation: number, words: SentWords): Promise<boolean>;
  setAccountStatus(accountId: string, status: EngineAccount['status'], actor: Actor): Promise<void>;
  /** Take one token from every bucket or none. */
  takeTokens(rules: BucketRule[]): Promise<{ ok: true } | { ok: false; waitMs: number }>;
  /** Opens an alert or refreshes the open one with the same dedupeKey. */
  openAlert(a: AlertInput): Promise<{ alert: Alert; created: boolean }>;
  markNotified(alertId: string): Promise<void>;
  resolveAlerts(match: { targetId?: string; accountId?: string; dedupeKey?: string }): Promise<number>;
  listOpenAlerts(workspaceId?: string): Promise<Alert[]>;
}

export interface PublishJob {
  targetId: string;
  generation: number;
}

export interface JobQueue {
  /** Durable delayed job. `key` is unique per enqueue; returns the queue's run id. */
  enqueue(job: PublishJob, runAt: number, key: string): Promise<string>;
  /** False when the queue no longer holds the run (finished, dropped, cancelled). */
  isLive(runId: string): Promise<boolean>;
}

export interface Notifier {
  /**
   * Push and email to the workspace's owners and admins. Returns false when nothing could be sent;
   * the alert then stays un-notified and the sweeper tries again next minute.
   */
  send(alert: Alert): Promise<boolean>;
}
