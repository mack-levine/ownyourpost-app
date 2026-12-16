// Connector contract, draft 0.1 (2026-10-30). Spec: docs/spec/connectors.md
// Every platform implements Connector in packages/connectors/<platform>/.
// Capabilities are data: the composer, validator, pre-flight and agent all read them.

export type Platform =
  | 'instagram' | 'facebook_page' | 'threads' | 'tiktok' | 'youtube'
  | 'pinterest' | 'linkedin' | 'x' | 'bluesky' | 'google_business'
  | 'mastodon' | 'telegram' | 'discord' | 'slack' | 'substack' | 'reddit';

export type PostType =
  | 'feed_image' | 'carousel' | 'reel_short' | 'story' | 'text' | 'thread'
  | 'pin' | 'document' | 'local_post' | 'video';

export type LengthUnit = 'utf16' | 'graphemes' | 'bytes_utf8' | 'x_weighted';

export interface MediaSpec {
  kind: 'image' | 'video' | 'document';
  mime: string[];                 // 'image/*' style wildcards allowed
  videoCodec?: string[];
  audioCodec?: string[];
  aspectRatios: { min: number; max: number; preferred?: number };   // width / height
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  maxBytes: number;
  minDurationMs?: number;
  maxDurationMs?: number;
  maxFps?: number;
}

export interface PostTypeCapability {
  type: PostType;
  media: { min: number; max: number; specs: MediaSpec[] };
  caption: { max: number; unit: LengthUnit; truncatesAt?: number; maxBytes?: number } | null;
  title?: { max: number; required: boolean };     // read from overrides.title
  firstComment?: boolean;
  altText?: { max: number };
  coverFrame?: boolean;
  collaborators?: { max: number };
  location?: boolean;
  link?: 'field' | 'in_caption' | 'none';
  publishFlow: 'single_call' | 'container_then_publish' | 'chunked_upload' | 'async_poll';
}

export interface PlatformCapabilities {
  platform: Platform;
  checkedAt: string;              // date the platform doc was last read, from docs/platforms/<platform>.md
  docUrl: string;
  postTypes: PostTypeCapability[];
  hashtags?: { max: number };
  mentions?: { max: number };
  links?: { max: number };
  nativeScheduling: boolean;
  canReadBackPost: boolean;       // false => proof is 'accepted_only'
  quota: QuotaRule[];
  requiresHumanConsentPerPost: boolean;   // TikTok, YouTube
  disclosureField?: string;               // e.g. Instagram is_ai_generated; owner-only, default off
  requiredUi?: string[];                  // e.g. TikTok's posting-screen elements
  requiredChoices?: string[];             // override keys the owner must set per post, e.g. TikTok 'privacyLevel'
  reviewGate?: { name: string; beforeApproval: string };
}

export interface QuotaRule {
  scope: 'app' | 'account';
  bucket: string;
  limit: number | 'api_reported';
  window: 'rolling_24h' | 'calendar_day_pt' | 'calendar_day_utc' | 'per_minute' | 'per_15_min' | 'per_hour';
  readEndpoint?: string;          // where the API reports remaining quota, if it does
}

// ---------- Validation ----------

export type Severity = 'error' | 'warning';

export interface ValidationResult {
  code: string;                   // stable, e.g. 'caption.too_long'
  severity: Severity;
  field: string;                  // e.g. 'caption', 'media[0].duration'
  message: string;                // plain sentence for the owner
  autoFix?: 'rerender' | 'truncate_suggest' | 'move_slot';
}

// ---------- Publishing ----------

export type ErrorClass =
  | 'retryable'          // rate limit, 5xx, processing not finished
  | 'system_fixable'     // media out of spec: re-render and retry
  | 'user_fixable'       // token expired, permission missing, account restricted, caption rule
  | 'permanent'
  | 'forced_disclosure'  // platform requires a disclosure: block and ask the owner
  | 'policy_hold';       // platform holding the post (e.g. spam review); wait, do not retry

export interface PlatformError {
  class: ErrorClass;
  code: string;                   // our catalog code, e.g. 'instagram.token_expired'
  platformCode?: string;
  retryAfterMs?: number;
  ownerMessage: string;           // "Instagram disconnected Pine Hill's account."
  ownerAction: string;            // "Reconnect it, then press Retry."
  mayHavePublished: boolean;      // true for timeouts and some 5xx => target goes to outcome_unknown
  affectsAccount?: boolean;       // token expired, permission missing, account restricted: every post on the account waits
}

export type PublishResult =
  | { ok: true; platformPostId: string; permalink?: string; state: 'published' | 'processing' }
  | { ok: false; error: PlatformError };

export interface StatusResult {
  state: 'processing' | 'published' | 'failed' | 'not_found';
  /** Set when the post got its own id only once it finished (Instagram); it replaces the id publish() gave. */
  platformPostId?: string;
  permalink?: string;
  error?: PlatformError;
}

export interface FindExistingQuery {
  captionHash: string;
  windowStart: string;            // ISO time
  windowEnd: string;
}

// ---------- Metrics ----------

export interface MetricValue {
  metric: string;                 // canonical name from docs/spec/metrics.md
  value: number | null;
  sourceField: string;
}

// ---------- The contract ----------

export interface TargetInput {
  targetId: string;
  accountId: string;
  postType: PostType;
  caption: string;
  overrides: Record<string, unknown>;
  media: Rendition[];
  disclosure: Record<string, boolean>;
  scheduledAt: string;
}

export interface Rendition {
  assetId: string;
  specKey: string;
  url: string;                    // short-lived signed URL
  mime: string;
  width: number;
  height: number;
  durationMs?: number;
  bytes: number;
}

export interface AccountCredentials {
  accountId: string;
  // Resolved from the secret store inside the job; never serialized or logged.
  accessToken: () => Promise<string>;
}

export interface Connector {
  capabilities(): PlatformCapabilities;
  /** False when the platform cannot be searched for a post that may already be up (TikTok). The engine then
   *  hands an uncertain publish to a person instead of sending it again. Leave unset when findExisting works. */
  readonly canFindExisting?: boolean;

  connectUrl(workspaceId: string, state: string): Promise<string>;
  handleCallback(params: URLSearchParams): Promise<{ accounts: ConnectedAccount[] }>;
  refresh(accountId: string): Promise<{ expiresAt?: string; refreshExpiresAt?: string }>;
  revoke(accountId: string): Promise<void>;      // human-approved only

  validate(target: TargetInput): ValidationResult[];     // pure; runs on schedule and at T-30
  prepareMedia(assetId: string, specKey: string): Promise<Rendition>;
  readQuota(creds: AccountCredentials): Promise<{ bucket: string; used: number; limit: number | null; resetsAt?: string }[]>;

  publish(creds: AccountCredentials, target: TargetInput, idempotencyKey: string): Promise<PublishResult>;
  getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult>;
  findExisting(creds: AccountCredentials, q: FindExistingQuery): Promise<{ platformPostId: string; permalink?: string } | null>;
  readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null>; // proof of delivery

  fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>>;
  fetchAccountMetrics(creds: AccountCredentials, range: { from: string; to: string }): Promise<Record<string, MetricValue[]>>;

  fetchComments?(creds: AccountCredentials, platformPostId: string): Promise<unknown[]>;   // v2
  replyToComment?(creds: AccountCredentials, commentId: string, text: string): Promise<void>; // v2, approval-gated
  deletePost(creds: AccountCredentials, platformPostId: string): Promise<void>;           // human-approved only

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError;
}

export interface ConnectedAccount {
  platformAccountId: string;
  handle?: string;
  displayName?: string;
  avatarUrl?: string;
  accountType: 'personal' | 'business' | 'creator' | 'page';
  grantedScopes: string[];
  tokenExpiresAt?: string;
  refreshExpiresAt?: string;
}
