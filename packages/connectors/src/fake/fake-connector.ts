import { createHash } from 'node:crypto';
import { getCapabilities, PLATFORM_LABELS } from '../capabilities';
import { captionHash } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, FindExistingQuery, MediaSpec, MetricValue, Platform,
  PlatformCapabilities, PlatformError, PostType, PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import {
  createRng, drawFault, mergeBehavior, resolveFault, scenario,
  type AccountBehavior, type Fault, type Rng, type ScenarioName,
} from './scenarios';

// ---------- Fake platform (in-memory) ----------

export type FakePostState = 'processing' | 'held' | 'published' | 'deleted';

export interface FakePost {
  platformPostId: string;
  accountId: string;
  targetId: string;
  idempotencyKey: string;
  caption: string;
  captionHash: string;
  postType: PostType;
  mediaCount: number;
  createdAt: string;
  permalink: string;
  state: FakePostState;
  checksLeft: number; // status checks left while processing or held
}

export type FakeErrorCode =
  | 'rate_limited' | 'quota_exceeded' | 'server_error' | 'response_lost' | 'carousel_item_failed'
  | 'token_expired' | 'media_out_of_spec' | 'invalid_post' | 'disclosure_required' | 'spam_review' | 'rejected';

/** The raw error the fake platform sends back. classifyError turns it into a PlatformError. */
export interface FakeRawError {
  status: number;
  body: { code: FakeErrorCode | string; message: string; retryAfterMs?: number; itemIndex?: number };
}

/** Thrown by publish when the connection drops. afterSend = the platform may have the post. */
export class FakeNetworkError extends Error {
  readonly afterSend: boolean;
  constructor(afterSend: boolean) {
    super(afterSend ? 'Connection dropped after the request was sent' : 'Connection refused before the request was sent');
    this.name = 'FakeNetworkError';
    this.afterSend = afterSend;
  }
}

const sha = (...parts: (string | number)[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex');

export class FakePlatform {
  private readonly posts = new Map<string, FakePost>();
  private readonly overrides = new Map<string, Partial<AccountBehavior>>();
  private readonly expired = new Set<string>();
  private readonly accountScripts = new Map<string, Fault[]>();
  private readonly targetScripts = new Map<string, Fault[]>();
  private readonly keyCalls = new Map<string, number>();
  private readonly publishCalls = new Map<string, number>();

  constructor(
    readonly platform: Platform,
    readonly seed: number | string,
    private readonly base: AccountBehavior,
    readonly now: () => number,
  ) {}

  // ----- configuration -----

  configureAccount(accountId: string, b: Partial<AccountBehavior>): void {
    this.overrides.set(accountId, { ...this.overrides.get(accountId), ...b });
  }

  behavior(accountId: string): AccountBehavior {
    return mergeBehavior(this.base, this.overrides.get(accountId) ?? {});
  }

  /** Queue outcomes for this account's next publish calls, ahead of random draws. */
  script(accountId: string, ...faults: Fault[]): void {
    this.accountScripts.set(accountId, [...(this.accountScripts.get(accountId) ?? []), ...faults]);
  }

  /** Queue outcomes for one target's next publish calls; checked before the account queue. */
  scriptTarget(targetId: string, ...faults: Fault[]): void {
    this.targetScripts.set(targetId, [...(this.targetScripts.get(targetId) ?? []), ...faults]);
  }

  expireToken(accountId: string): void { this.expired.add(accountId); }
  reconnect(accountId: string): void { this.expired.delete(accountId); }
  isTokenExpired(accountId: string): boolean { return this.expired.has(accountId); }

  // ----- inspection -----

  allPosts(): FakePost[] {
    return [...this.posts.values()].map((p) => ({ ...p })).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.platformPostId.localeCompare(b.platformPostId));
  }

  livePosts(): FakePost[] { return this.allPosts().filter((p) => p.state !== 'deleted'); }

  countByCaption(accountId: string, hash: string): number {
    let n = 0;
    for (const p of this.posts.values()) if (p.accountId === accountId && p.captionHash === hash && p.state !== 'deleted') n++;
    return n;
  }

  /** Every (account, caption hash) stored more than once. Empty means no duplicates. */
  duplicates(): { accountId: string; captionHash: string; count: number; platformPostIds: string[] }[] {
    const groups = new Map<string, FakePost[]>();
    for (const p of this.posts.values()) {
      if (p.state === 'deleted') continue;
      const k = `${p.accountId}\u0000${p.captionHash}`;
      groups.set(k, [...(groups.get(k) ?? []), p]);
    }
    return [...groups.values()].filter((g) => g.length > 1).map((g) => ({
      accountId: g[0]!.accountId, captionHash: g[0]!.captionHash, count: g.length, platformPostIds: g.map((p) => p.platformPostId),
    }));
  }

  quotaUsage(accountId: string): { publishCalls: number; postsInWindow: number; limit: number | null; windowMs: number | null; resetsAt?: string } {
    const limit = this.behavior(accountId).postLimit;
    const windowMs = limit?.windowMs ?? 86_400_000;
    const since = this.now() - windowMs;
    const inWindow = [...this.posts.values()]
      .filter((p) => p.accountId === accountId && p.state !== 'deleted' && Date.parse(p.createdAt) > since)
      .map((p) => Date.parse(p.createdAt))
      .sort((a, b) => a - b);
    const oldest = inWindow[0];
    return {
      publishCalls: this.publishCalls.get(accountId) ?? 0,
      postsInWindow: inWindow.length,
      limit: limit?.max ?? null,
      windowMs: limit ? windowMs : null,
      ...(oldest !== undefined ? { resetsAt: new Date(oldest + windowMs).toISOString() } : {}),
    };
  }

  totalPublishCalls(): number {
    let n = 0;
    for (const v of this.publishCalls.values()) n += v;
    return n;
  }

  // ----- used by FakeConnector -----

  /** @internal */
  countCall(accountId: string): void { this.publishCalls.set(accountId, (this.publishCalls.get(accountId) ?? 0) + 1); }

  /** @internal Index of this call among calls with the same (account, key). */
  callIndex(accountId: string, key: string): number {
    const k = `${accountId}\u0000${key}`;
    const n = this.keyCalls.get(k) ?? 0;
    this.keyCalls.set(k, n + 1);
    return n;
  }

  /** @internal */
  nextFault(accountId: string, targetId: string, rng: Rng, b: AccountBehavior): Fault {
    return this.targetScripts.get(targetId)?.shift() ?? this.accountScripts.get(accountId)?.shift() ?? drawFault(rng, b);
  }

  /** @internal */
  store(t: TargetInput, accountId: string, key: string, n: number, state: FakePostState, checksLeft = 0): FakePost {
    const platformPostId = `${this.platform}_${sha(this.seed, accountId, key, n).slice(0, 16)}`;
    const post: FakePost = {
      platformPostId, accountId, targetId: t.targetId, idempotencyKey: key, caption: t.caption,
      captionHash: captionHash(t.caption), postType: t.postType, mediaCount: t.media.length,
      createdAt: new Date(this.now()).toISOString(),
      permalink: `https://fake.invalid/${this.platform}/${encodeURIComponent(accountId)}/${platformPostId}`,
      state, checksLeft,
    };
    this.posts.set(platformPostId, post);
    return post;
  }

  /** @internal Live reference, not a copy. */
  get(platformPostId: string): FakePost | undefined { return this.posts.get(platformPostId); }

  /** @internal */
  byKey(accountId: string, key: string): FakePost | undefined {
    for (const p of this.posts.values()) if (p.accountId === accountId && p.idempotencyKey === key && p.state !== 'deleted') return p;
    return undefined;
  }

  /** @internal Earliest live post matching the caption hash inside [startMs, endMs]. */
  find(accountId: string, hash: string, startMs: number, endMs: number): FakePost | undefined {
    let best: FakePost | undefined;
    for (const p of this.posts.values()) {
      if (p.accountId !== accountId || p.captionHash !== hash || p.state === 'deleted') continue;
      const t = Date.parse(p.createdAt);
      if (t < startMs || t > endMs) continue;
      if (!best || p.createdAt < best.createdAt) best = p;
    }
    return best;
  }
}

// ---------- Connector ----------

export interface FakeConnectorOptions {
  platform?: Platform;            // default 'instagram'; capabilities come from capabilities/<platform>.ts
  seed?: number | string;         // default 1
  scenario?: ScenarioName;        // default 'healthy'
  behavior?: Partial<AccountBehavior>;                    // on top of the scenario, every account
  accounts?: Record<string, Partial<AccountBehavior>>;    // per account
  capabilities?: PlatformCapabilities;
  now?: () => number;             // default Date.now
}

// Validation failures the real platform would also refuse (ours-only checks like consent are not here).
const PLATFORM_SIDE = /^(media|caption|post_type|title|privacy)\./;

export class FakeConnector implements Connector {
  readonly fakePlatform: FakePlatform;
  private readonly caps: PlatformCapabilities;
  private readonly label: string;

  constructor(opts: FakeConnectorOptions = {}) {
    this.caps = opts.capabilities ?? getCapabilities(opts.platform ?? 'instagram');
    this.label = PLATFORM_LABELS[this.caps.platform];
    this.fakePlatform = new FakePlatform(this.caps.platform, opts.seed ?? 1, scenario(opts.scenario ?? 'healthy', opts.behavior), opts.now ?? Date.now);
    for (const [id, b] of Object.entries(opts.accounts ?? {})) this.fakePlatform.configureAccount(id, b);
  }

  capabilities(): PlatformCapabilities { return this.caps; }

  async connectUrl(workspaceId: string, state: string): Promise<string> {
    const q = new URLSearchParams({ workspace: workspaceId, state, platform: this.caps.platform });
    return `https://fake.invalid/oauth/authorize?${q.toString()}`;
  }

  async handleCallback(params: URLSearchParams): Promise<{ accounts: ConnectedAccount[] }> {
    const ids = (params.get('accounts') ?? 'fake-account-1').split(',').filter(Boolean);
    const expires = new Date(this.fakePlatform.now() + 60 * 86_400_000).toISOString();
    return {
      accounts: ids.map((id) => ({
        platformAccountId: id, handle: id, displayName: id, accountType: 'business', grantedScopes: ['fake.publish', 'fake.read'], tokenExpiresAt: expires,
      })),
    };
  }

  async refresh(accountId: string): Promise<{ expiresAt?: string }> {
    this.fakePlatform.reconnect(accountId);
    return { expiresAt: new Date(this.fakePlatform.now() + 60 * 86_400_000).toISOString() };
  }

  async revoke(accountId: string): Promise<void> { this.fakePlatform.expireToken(accountId); }

  validate(target: TargetInput): ValidationResult[] { return validateTarget(this.caps, target); }

  /** specKey is '<postType>' or '<postType>:<specIndex>'. Returns a rendition inside that spec. */
  async prepareMedia(assetId: string, specKey: string): Promise<Rendition> {
    const [type, idx] = specKey.split(':');
    const pt = this.caps.postTypes.find((t) => t.type === type && t.media.specs.length) ?? this.caps.postTypes.find((t) => t.media.specs.length);
    const spec: MediaSpec | undefined = pt?.media.specs[Number(idx ?? 0)] ?? pt?.media.specs[0];
    if (!spec) throw new Error(`${this.label} takes no media`);
    const fallback = { image: 'image/jpeg', video: 'video/mp4', document: 'application/pdf' }[spec.kind];
    const concrete = spec.mime.find((m) => !m.endsWith('*') && mediaKind(m) === spec.kind) ?? fallback;
    const aspect = spec.aspectRatios.preferred ?? Math.min(Math.max(1, spec.aspectRatios.min), spec.aspectRatios.max);
    let width = Math.min(1080, spec.maxWidth ?? 1080);
    let height = Math.round(width / aspect);
    if (spec.maxHeight !== undefined && height > spec.maxHeight) {
      height = spec.maxHeight;
      width = Math.round(height * aspect);
    }
    const r: Rendition = {
      assetId, specKey, url: `https://fake.invalid/media/${encodeURIComponent(assetId)}/${encodeURIComponent(specKey)}`,
      mime: concrete, width, height, bytes: Math.min(500_000, spec.maxBytes),
    };
    if (spec.kind === 'video') r.durationMs = Math.min(Math.max(15_000, spec.minDurationMs ?? 0), spec.maxDurationMs ?? 15_000);
    return r;
  }

  async readQuota(creds: AccountCredentials) {
    const u = this.fakePlatform.quotaUsage(creds.accountId);
    return [
      { bucket: 'posts', used: u.postsInWindow, limit: u.limit, ...(u.resetsAt ? { resetsAt: u.resetsAt } : {}) },
      { bucket: 'publish_calls', used: u.publishCalls, limit: null },
    ];
  }

  async publish(creds: AccountCredentials, target: TargetInput, idempotencyKey: string): Promise<PublishResult> {
    const p = this.fakePlatform;
    const acct = creds.accountId;
    await creds.accessToken();
    p.countCall(acct);
    if (p.isTokenExpired(acct)) return this.fail(401, 'token_expired', 'Access token has expired');

    const b = p.behavior(acct);
    if (b.honorIdempotency) {
      const prior = p.byKey(acct, idempotencyKey);
      if (prior) return this.ok(prior);
    }

    const refused = validateTarget(this.caps, target).find((r) => r.severity === 'error' && PLATFORM_SIDE.test(r.code));
    if (refused) return this.fail(400, refused.code.startsWith('media.') ? 'media_out_of_spec' : 'invalid_post', refused.message);

    const q = p.quotaUsage(acct);
    if (q.limit !== null && q.postsInWindow >= q.limit) {
      const retryAfterMs = q.resetsAt ? Math.max(1000, Date.parse(q.resetsAt) - p.now()) : b.retryAfterMs;
      return this.fail(429, 'quota_exceeded', 'Publishing limit reached', { retryAfterMs });
    }

    const n = p.callIndex(acct, idempotencyKey);
    const rng = createRng(p.seed, acct, idempotencyKey, n);
    const fault = resolveFault(p.nextFault(acct, target.targetId, rng, b), rng, b);
    const store = (state: FakePostState, checks = 0) => p.store(target, acct, idempotencyKey, n, state, checks);

    switch (fault.kind) {
      case 'ok':
        return this.ok(store('published'));
      case 'processing':
        return this.ok(store('processing', fault.checks ?? b.processingChecks));
      case 'policy_hold':
        return this.ok(store('held', fault.checks ?? b.policyHoldChecks));
      case 'rate_limit':
        return this.fail(429, 'rate_limited', 'Too many requests', { retryAfterMs: fault.retryAfterMs ?? b.retryAfterMs });
      case 'server_error':
        if (!fault.mayHavePublished) return this.fail(503, 'server_error', 'Service unavailable');
        if (fault.stored) store('published');
        return this.fail(500, 'server_error', 'Internal error after the request was accepted');
      case 'partial_carousel': {
        if (target.media.length < 2) return this.ok(store('published'));
        const itemIndex = fault.failedIndex ?? Math.floor(rng() * target.media.length);
        return this.fail(400, 'carousel_item_failed', `Carousel item ${itemIndex} failed to process`, { itemIndex });
      }
      case 'token_expired':
        if (b.stickyTokenExpiry) p.expireToken(acct);
        return this.fail(401, 'token_expired', 'Access token expired during media upload');
      case 'lost_response':
        store('published');
        if (fault.via === 'throw') throw new FakeNetworkError(true);
        return this.fail(504, 'response_lost', 'Upstream timed out after accepting the request');
      case 'media_out_of_spec':
        return this.fail(400, 'media_out_of_spec', 'Media failed processing: unsupported encoding');
      case 'forced_disclosure': {
        const field = this.caps.disclosureField;
        if (field && target.disclosure?.[field] === true) return this.ok(store('published'));
        return this.fail(422, 'disclosure_required', 'This content requires a synthetic-media disclosure');
      }
      case 'permanent':
        return this.fail(400, 'rejected', 'Post rejected');
    }
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    const post = this.fakePlatform.get(platformPostId);
    if (!post || post.accountId !== creds.accountId || post.state === 'deleted') return { state: 'not_found' };
    if (post.state === 'processing' || post.state === 'held') {
      if (post.checksLeft > 0) {
        post.checksLeft--;
        return post.state === 'held'
          ? { state: 'processing', error: this.classifyError({ status: 200, body: { code: 'spam_review', message: 'Under review' } }) }
          : { state: 'processing' };
      }
      post.state = 'published';
    }
    return { state: 'published', permalink: post.permalink };
  }

  async findExisting(creds: AccountCredentials, q: FindExistingQuery): Promise<{ platformPostId: string; permalink?: string } | null> {
    const post = this.fakePlatform.find(creds.accountId, q.captionHash, Date.parse(q.windowStart), Date.parse(q.windowEnd));
    return post ? { platformPostId: post.platformPostId, permalink: post.permalink } : null;
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    if (!this.caps.canReadBackPost) return null;
    const post = this.fakePlatform.get(platformPostId);
    return post && post.accountId === creds.accountId && post.state === 'published' ? { permalink: post.permalink } : null;
  }

  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const out: Record<string, MetricValue[]> = {};
    for (const id of platformPostIds) {
      const post = this.fakePlatform.get(id);
      if (!post || post.accountId !== creds.accountId) continue;
      const rng = createRng(this.fakePlatform.seed, 'metrics', id);
      out[id] = [
        { metric: 'views', value: Math.floor(rng() * 5000), sourceField: 'fake.views' },
        { metric: 'likes', value: Math.floor(rng() * 300), sourceField: 'fake.likes' },
      ];
    }
    return out;
  }

  async fetchAccountMetrics(creds: AccountCredentials, range: { from: string; to: string }): Promise<Record<string, MetricValue[]>> {
    const rng = createRng(this.fakePlatform.seed, 'account', creds.accountId, range.from, range.to);
    return { [creds.accountId]: [{ metric: 'followers', value: Math.floor(rng() * 10_000), sourceField: 'fake.followers_count' }] };
  }

  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const post = this.fakePlatform.get(platformPostId);
    if (post && post.accountId === creds.accountId) post.state = 'deleted';
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    const P = this.label;
    if (raw.thrown !== undefined) {
      if (raw.thrown instanceof FakeNetworkError && !raw.thrown.afterSend) {
        return this.err('retryable', 'network_not_sent', `We couldn't reach ${P}, so nothing was posted.`, "Nothing to do; we'll try again shortly.", false);
      }
      const known = raw.thrown instanceof FakeNetworkError;
      return this.err('retryable', known ? 'network_after_send' : 'unknown_exception',
        `The connection to ${P} dropped after we sent the post, so it may already be up.`,
        "Nothing to do; we're checking before we try again.", true);
    }
    const status = raw.status ?? 0;
    const body = isRawBody(raw.body) ? raw.body : undefined;
    const code = body?.code;
    const wait = (ms: number | undefined) => (ms ? `in about ${Math.max(1, Math.ceil(ms / 60_000))} minute${ms > 60_000 ? 's' : ''}` : 'shortly');
    switch (code) {
      case 'rate_limited':
        return this.err('retryable', 'rate_limited', `${P} is limiting how fast we can post right now.`, `Nothing to do; we'll try again ${wait(body?.retryAfterMs)}.`, false, code, body?.retryAfterMs);
      case 'quota_exceeded':
        return this.err('retryable', 'quota_exceeded', `${P}'s posting limit for this account is used up for now.`, `Nothing to do; we'll post it when the limit resets ${wait(body?.retryAfterMs)}.`, false, code, body?.retryAfterMs);
      case 'server_error':
        return status === 503
          ? this.err('retryable', 'server_error', `${P} had a temporary problem and didn't take the post.`, "Nothing to do; we'll try again shortly.", false, code)
          : this.err('retryable', 'server_error_maybe_posted', `${P} had a server error. We're checking whether the post went up before trying again.`, "None; we'll update you in 10 minutes.", true, code);
      case 'response_lost':
        return this.err('retryable', 'response_lost', `${P} stopped responding after we sent the post, so it may already be up.`, "Nothing to do; we're checking before we try again.", true, code);
      case 'carousel_item_failed': {
        const item = typeof body?.itemIndex === 'number' ? `Item ${body.itemIndex + 1}` : 'One item';
        return this.err('retryable', 'carousel_item_failed', `${item} of the carousel didn't upload to ${P}, so nothing was posted.`, "Nothing to do; we'll upload it again.", false, code);
      }
      case 'token_expired':
        return { ...this.err('user_fixable', 'token_expired', `${P} disconnected this account.`, 'Reconnect it, then press Retry.', false, code), affectsAccount: true };
      case 'media_out_of_spec':
        return this.err('system_fixable', 'media_out_of_spec', `${P} couldn't use the photo or video in this post as it was.`, "Nothing to do; we'll convert it and try once more.", false, code);
      case 'invalid_post':
        return this.err('user_fixable', 'invalid_post', body?.message || `${P} refused the post as written.`, 'Edit the post, then press Retry.', false, code);
      case 'disclosure_required':
        return this.err('forced_disclosure', 'disclosure_required', `${P} will only take this post with its altered or synthetic media label turned on.`, `Decide whether to turn the label on or remove ${P} from this post.`, false, code);
      case 'spam_review':
        return this.err('policy_hold', 'spam_review', `${P} is reviewing this post as possible spam. These usually clear in 24 to 48 hours.`, 'Nothing to do yet.', false, code);
      case 'rejected':
        return this.err('permanent', 'rejected', `${P} refused this post and won't accept it as it is.`, `Check the post against ${P}'s rules, then make a new version.`, false, code);
    }
    if (status === 429) return this.err('retryable', 'unknown_rate_limit', `${P} asked us to slow down.`, "Nothing to do; we'll try again shortly.", false, code);
    if (status >= 500 || status === 0) {
      return this.err('retryable', 'unknown', `${P} returned an error we don't recognize yet, and the post may have gone up.`, "Nothing to do; we're checking before we try again.", true, code);
    }
    return this.err('permanent', 'unknown', `${P} refused the post with an error we don't recognize yet.`, 'Press Retry. If it fails again, contact support.', false, code);
  }

  // ----- helpers -----

  private err(cls: PlatformError['class'], code: string, ownerMessage: string, ownerAction: string, mayHavePublished: boolean, platformCode?: string, retryAfterMs?: number): PlatformError {
    const e: PlatformError = { class: cls, code: `fake.${code}`, ownerMessage, ownerAction, mayHavePublished };
    if (platformCode !== undefined) e.platformCode = platformCode;
    if (retryAfterMs !== undefined) e.retryAfterMs = retryAfterMs;
    return e;
  }

  private ok(post: FakePost): PublishResult {
    return { ok: true, platformPostId: post.platformPostId, permalink: post.permalink, state: post.state === 'published' ? 'published' : 'processing' };
  }

  private fail(status: number, code: FakeErrorCode, message: string, extra: Partial<FakeRawError['body']> = {}): PublishResult {
    return { ok: false, error: this.classifyError({ status, body: { code, message, ...extra } }) };
  }
}

function isRawBody(b: unknown): b is FakeRawError['body'] {
  return typeof b === 'object' && b !== null && typeof (b as { code?: unknown }).code === 'string';
}
