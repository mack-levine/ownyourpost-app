// Threads connector: words, one photo, one video (2026-12-15), or a carousel of 2 to 20 photos. Platform notes: docs/platforms/threads.md
// (checked 2026-11-10; photos and carousels 2026-11-11). Posting is: make a container (for a carousel, one per
// photo and then the carousel itself), wait until Threads has it ready, then publish it. Only the publish call
// can put a post up, and Threads offers no idempotency key, so a lost answer there is settled by looking for
// the post by its words (findExisting). Threads fetches each photo from its signed address itself.
import { threads as THREADS_CAPS } from '../capabilities/threads';
import type { Fetch } from '../bluesky/xrpc';
import { captionHash, lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, FindExistingQuery, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, replyRef, threadParts, validateTarget } from '../validate';
import { classifyMetaError, type MetaPhase } from './errors';
import { graph, GraphError, THREADS_GRAPH, THREADS_VERSION } from './graph';
import { altTexts, classifyRawMeta, insightValues, isBadRequest, isMissing, sumOf } from './shared';

const WHO = { prefix: 'threads', label: 'Threads' } as const;
const V = `/${THREADS_VERSION}`;

export interface ThreadsSession { userId: string; accessToken: string }
export type ThreadsSessionProvider = (accountId: string) => Promise<ThreadsSession>;

export interface ThreadsConnectorOptions {
  sessions: ThreadsSessionProvider;
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface ThreadOut { id: string; text?: string; permalink?: string; timestamp?: string }
interface ThreadList { data?: unknown; paging?: { cursors?: { after?: unknown }; next?: unknown } }

/**
 * Pauses between checks on whether a new container is ready to publish. Meta suggests about 30 seconds on
 * average (docs/platforms/threads.md); words are usually ready at the first check, photos take longer.
 */
const READY_WAITS_MS = [1_000, 2_000, 3_000, 4_000, 5_000, 5_000, 5_000, 5_000];
/** Most waiting one post may do in total, carousel items included, so a run stays inside its time limit. */
const READY_BUDGET_MS = 60_000;
interface Budget { leftMs: number }
/**
 * A video Threads is still preparing after the run's waiting is handed back as `container:<id>`, "processing", as
 * Instagram does: getStatus() publishes it once FINISHED, so a long video never holds a run past its time limit.
 */
const CONTAINER = 'container:';
/** Carousel item counts, from capabilities (docs: at least 2 children, at most 20). */
const CAROUSEL = THREADS_CAPS.postTypes.find((t) => t.type === 'carousel')!.media;
/** A post with no words looks like any other bare photo, so it can never be searched for by its words. */
const EMPTY_CAPTION = captionHash('');
/** Pages of 100 read when looking for a post. The window is a few hours of one account's posts, so one is usual. */
const FIND_PAGES = 10;

const containerFailed = (st: { status?: string; error_message?: string }) =>
  new GraphError(400, 100, null, 'ContainerError', st.error_message ?? `the post could not be prepared (${st.status})`, false, new Headers());

export class ThreadsConnector implements Connector {
  private readonly http: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: ThreadsConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return THREADS_CAPS; }

  // Sign-in needs the app's secret, which lives in the web app: see threads-oauth.ts and the web app's
  // connect action. These two are not how accounts get connected.
  async connectUrl(): Promise<string> { throw new Error('Threads sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Threads sign-in ends in the web app.'); }

  /** Tokens are renewed by the session provider when a run first needs the account. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }

  /** The owner removes Own Your Post in Threads' settings (Account, Website permissions). */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] {
    const out = validateTarget(THREADS_CAPS, target);
    // Replying to its own post needs threads_manage_replies, which Own Your Post does not ask for yet.
    if (threadParts(target.overrides)) {
      out.push({ code: 'thread.needs_permission', severity: 'error', field: 'parts', message: 'Own Your Post can’t post a thread to Threads by itself yet. Write a shorter version, or post this account by hand.' });
    }
    return out;
  }

  /** Threads scales photo width itself (320 to 1440), so photos go as they are; nothing is re-rendered for it yet. */
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos to Threads as they are and cannot re-render them for Threads yet.'); }

  /** The limiter covers Threads' 250 posts a day from capabilities. */
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: {
        class: 'user_fixable', code: 'threads.no_video', mayHavePublished: false,
        ownerMessage: 'Own Your Post publishes one video on its own to Threads, and this post mixes a video with other files.',
        ownerAction: 'Keep one video, or only photos, then press Retry.',
      } };
    }
    if (media.length > CAROUSEL.max) {
      return { ok: false, error: {
        class: 'user_fixable', code: 'threads.too_many_photos', mayHavePublished: false,
        ownerMessage: `Threads takes up to ${CAROUSEL.max} photos in one post, and this post has ${media.length}.`,
        ownerAction: `Remove ${media.length - CAROUSEL.max}, then press Retry.`,
      } };
    }
    let phase: MetaPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const text = lfOnly(target.caption) || undefined;
      const alts = altTexts(target.overrides.altText, media.length);
      const budget: Budget = { leftMs: READY_BUDGET_MS };
      let containerId: string;
      // A later part of a thread. Threads needs the threads_manage_replies permission for this, which Own Your Post
      // does not ask for yet, so validate() refuses threads until it does.
      const replyTo = replyRef(target.overrides.replyTo);
      if (media.length === 0) {
        containerId = await this.createContainer(s, { media_type: 'TEXT', text, reply_to_id: replyTo?.id });
      } else if (videos) {
        containerId = await this.createContainer(s, { media_type: 'VIDEO', video_url: media[0]!.url, text, alt_text: alts[0] });
      } else if (media.length === 1) {
        containerId = await this.createContainer(s, { media_type: 'IMAGE', image_url: media[0]!.url, text, alt_text: alts[0] });
      } else {
        // Make every item first so Threads fetches the photos side by side, then wait for each in order.
        const items: string[] = [];
        for (const [i, m] of media.entries()) {
          items.push(await this.createContainer(s, { media_type: 'IMAGE', is_carousel_item: true, image_url: m.url, alt_text: alts[i] }));
        }
        for (const id of items) await this.waitUntilReady(s, id, budget);
        containerId = await this.createContainer(s, { media_type: 'CAROUSEL', children: items.join(','), text });
      }
      if (videos && !(await this.isReady(s, containerId, budget))) return { ok: true, platformPostId: CONTAINER + containerId, state: 'processing' };
      if (!videos) await this.waitUntilReady(s, containerId, budget);
      phase = 'publish';
      const out = await this.call<{ id?: unknown }>(`${V}/${s.userId}/threads_publish`, s, 'POST', { creation_id: containerId });
      if (typeof out?.id !== 'string' || !out.id) {
        // Threads took the publish but didn't say which post it made: it may be up, so it must not be sent again.
        return { ok: false, error: {
          class: 'retryable', code: 'threads.no_post_id', mayHavePublished: true,
          ownerMessage: 'Threads took the post but didn’t say which post it made.',
          ownerAction: 'Nothing to do; we’re checking whether it went up.',
        } };
      }
      // The post is up from here on. A failed lookup of its address must not turn that into a failure.
      const permalink = await this.permalink(s, out.id).catch(() => undefined);
      return { ok: true, platformPostId: out.id, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      return { ok: false, error: classifyMetaError(e, phase, WHO, this.now()) };
    }
  }

  private async createContainer(s: ThreadsSession, params: Record<string, string | boolean | undefined>): Promise<string> {
    return (await this.call<{ id: string }>(`${V}/${s.userId}/threads`, s, 'POST', params)).id;
  }

  /**
   * Publishes only a container Threads reports as FINISHED. One that is still being prepared after the
   * last check is a "try again shortly": nothing was posted, and the next try makes a fresh container.
   */
  private async waitUntilReady(s: ThreadsSession, containerId: string, budget: Budget): Promise<void> {
    if (!(await this.isReady(s, containerId, budget))) {
      throw new GraphError(503, null, null, 'ContainerNotReady', 'Threads was still preparing the post', true, new Headers());
    }
  }

  /** True once FINISHED; false when still being prepared after the waiting this run may do. Throws if it failed. */
  private async isReady(s: ThreadsSession, containerId: string, budget: Budget): Promise<boolean> {
    for (let i = 0; ; i++) {
      const st = await this.containerStatus(s, containerId);
      if (st.status === 'FINISHED') return true;
      if (st.status === 'ERROR' || st.status === 'EXPIRED') throw containerFailed(st);
      const wait = READY_WAITS_MS[i];
      if (wait === undefined || wait > budget.leftMs) return false;
      budget.leftMs -= wait;
      await this.sleep(wait);
    }
  }

  private async containerStatus(s: ThreadsSession, containerId: string): Promise<{ status?: string; error_message?: string }> {
    return this.call<{ status?: string; error_message?: string }>(`${V}/${containerId}`, s, 'GET', { fields: 'status,error_message' });
  }

  private async permalink(s: ThreadsSession, id: string): Promise<string | undefined> {
    const p = await this.call<ThreadOut>(`${V}/${id}`, s, 'GET', { fields: 'id,permalink' });
    return typeof p?.permalink === 'string' && p.permalink ? p.permalink : undefined;
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      if (platformPostId.startsWith(CONTAINER)) return await this.finish(s, platformPostId.slice(CONTAINER.length));
      const p = await this.call<ThreadOut>(`${V}/${platformPostId}`, s, 'GET', { fields: 'id,permalink' });
      return { state: 'published', ...(p.permalink ? { permalink: p.permalink } : {}) };
    } catch (e) {
      if (isMissing(e)) return { state: 'not_found' };
      return { state: 'processing', error: classifyMetaError(e, 'read', WHO, this.now()) };
    }
  }

  /** Publishes a video container once Threads has it ready; a container already published counts as up. */
  private async finish(s: ThreadsSession, containerId: string): Promise<StatusResult> {
    const st = await this.containerStatus(s, containerId);
    if (st.status === 'PUBLISHED') return { state: 'published' };
    if (st.status === 'ERROR' || st.status === 'EXPIRED') return { state: 'failed', error: classifyMetaError(containerFailed(st), 'prepare', WHO, this.now()) };
    if (st.status !== 'FINISHED') return { state: 'processing' };
    let id: string;
    try {
      id = (await this.call<{ id: string }>(`${V}/${s.userId}/threads_publish`, s, 'POST', { creation_id: containerId })).id;
    } catch (e) {
      const error = classifyMetaError(e, 'publish', WHO, this.now());
      if (!error.mayHavePublished) {
        // Another run may have published it between the two calls above.
        if ((await this.containerStatus(s, containerId).catch(() => ({ status: '' }))).status === 'PUBLISHED') return { state: 'published' };
        return { state: 'failed', error };
      }
      return { state: 'processing', error };
    }
    const permalink = await this.permalink(s, id).catch(() => undefined);
    return { state: 'published', platformPostId: id, ...(permalink ? { permalink } : {}) };
  }

  /** Never publishes anything: a container only counts here once Threads says it was published. */
  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    if (platformPostId.startsWith(CONTAINER)) {
      const s = await this.opts.sessions(creds.accountId);
      return (await this.containerStatus(s, platformPostId.slice(CONTAINER.length))).status === 'PUBLISHED' ? {} : null;
    }
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  /**
   * The account's own posts inside the window (words, photo and carousel posts alike), matched by caption hash. "Not there" (null) lets the engine
   * post again, so it is only said after every page was read and every answer had the expected shape.
   * Anything short of that throws, and the engine keeps checking instead.
   */
  async findExisting(creds: AccountCredentials, q: FindExistingQuery): Promise<{ platformPostId: string; permalink?: string } | null> {
    // A photo post with no words looks like any other bare photo, so "not there" could never be said safely.
    if (q.captionHash === EMPTY_CAPTION) throw new Error('A Threads post with no words cannot be told apart from other photo posts');
    const s = await this.opts.sessions(creds.accountId);
    let after: string | undefined;
    for (let page = 0; page < FIND_PAGES; page++) {
      const out = await this.call<ThreadList>(`${V}/${s.userId}/threads`, s, 'GET', {
        fields: 'id,text,permalink,timestamp', limit: 100, after,
        since: Math.floor(Date.parse(q.windowStart) / 1000), until: Math.ceil(Date.parse(q.windowEnd) / 1000),
      });
      if (!Array.isArray(out.data)) throw new Error('Threads answered the post list in a shape we do not know');
      for (const p of out.data as (ThreadOut | null)[]) {
        // A post with no words (a repost, a bare photo) is a real entry that cannot be ours. An entry with
        // no id, or words that are not text, is one we could not check.
        if (!p || typeof p.id !== 'string' || !p.id || (p.text !== undefined && p.text !== null && typeof p.text !== 'string')) {
          throw new Error('Threads listed a post we could not read');
        }
        if (typeof p.text === 'string' && captionHash(p.text) === q.captionHash) {
          return { platformPostId: p.id, ...(p.permalink ? { permalink: p.permalink } : {}) };
        }
      }
      if (!out.paging?.next) return null;
      const next = out.paging.cursors?.after;
      if (typeof next !== 'string' || !next || !out.data.length) throw new Error('Threads said there were more posts but not how to read them');
      after = next;
    }
    throw new Error('Threads has more posts in this window than we read');
  }

  /**
   * Each post's numbers from its insights (needs threads_manage_insights). Threads has no other place to read
   * them, so a missing permission is thrown like any account-wide refusal. A post Threads no longer has is left
   * out. Never posts anything. docs/platforms/threads.md, "Re-read 2026-12-02: post numbers".
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const out: Record<string, MetricValue[]> = {};
    if (!platformPostIds.length) return out;
    const s = await this.opts.sessions(creds.accountId);
    for (const id of platformPostIds) {
      let v: Map<string, number>;
      try {
        v = insightValues(await this.call<unknown>(`${V}/${id}/insights`, s, 'GET', { metric: 'views,likes,replies,reposts,quotes,shares' }));
      } catch (e) {
        if (isMissing(e) || isBadRequest(e)) continue;
        throw e;
      }
      out[id] = [
        { metric: 'views', value: v.get('views') ?? null, sourceField: 'views' },
        { metric: 'likes', value: v.get('likes') ?? null, sourceField: 'likes' },
        { metric: 'comments', value: v.get('replies') ?? null, sourceField: 'replies' },
        { metric: 'shares', value: sumOf(v, ['reposts', 'quotes', 'shares']), sourceField: 'reposts+quotes+shares' },
      ];
    }
    return out;
  }

  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /** Human-approved only; the engine and app enforce that before calling. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const s = await this.opts.sessions(creds.accountId);
    await this.call(`${V}/${platformPostId}`, s, 'DELETE');
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    return classifyRawMeta(raw, WHO, this.now());
  }

  private call<T>(path: string, s: ThreadsSession, method: 'GET' | 'POST' | 'DELETE', params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return graph<T>(this.http, THREADS_GRAPH, path, { method, token: s.accessToken, ...(params ? { params } : {}) });
  }
}
