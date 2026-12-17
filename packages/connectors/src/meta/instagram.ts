// Instagram connector: one photo, a carousel of 2 to 10 photos, or one Reel. Platform notes:
// docs/platforms/instagram.md (re-read 2026-12-03). Calls go to graph.facebook.com with the token from
// Meta's Unified login (instagram-oauth.ts); the publishing calls are the same as before. Posting is: make a container (for a carousel, one per
// photo and then the carousel itself), wait until Instagram has it ready, then publish it. Instagram fetches
// each file from its signed address itself.
//
// A container can be published only once, so its id stands in for the post until the post's own id is known
// (`container:<id>`). publish() answers "processing" with it when the container needs longer than this run
// may wait, or when the publish answer was lost; getStatus() then publishes it, or sees that it already was.
// Nothing is ever sent again in a new container while the first one may have gone up. If even the container's
// id was lost (the run stopped halfway), the engine hands the post to a person (canFindExisting): two posts
// may share their words, so a search could not settle it.
import { instagram as INSTAGRAM_CAPS } from '../capabilities/instagram';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { classifyMetaError } from './errors';
import { FACEBOOK_GRAPH, graph, GraphError, META_VERSION } from './graph';
import { altTexts, classifyRawMeta, count, insightValues, isBadRequest, isMissing, isPermissionRefusal, sumOf } from './shared';

const WHO = { prefix: 'instagram', label: 'Instagram' } as const;
const V = `/${META_VERSION}`;
const CONTAINER = 'container:';

export interface InstagramSession { userId: string; accessToken: string }
export type InstagramSessionProvider = (accountId: string) => Promise<InstagramSession>;

export interface InstagramConnectorOptions {
  sessions: InstagramSessionProvider;
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface MediaOut { permalink?: unknown }

const READY_WAITS_MS = [1_000, 2_000, 3_000, 4_000, 5_000, 5_000, 5_000, 5_000];
/** Most waiting one post may do inside a run, carousel items included. */
const READY_BUDGET_MS = 40_000;
/** Own Your Post's own limit on photos in one post (Meta's error page says 10, its publishing page 20). */
const CAROUSEL_MAX = 10;
/** Insights read for a feed post or a Reel; all are valid for both (docs/platforms/instagram.md, 2026-12-02). */
const IG_METRICS = ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'reposts'];

/** Meta's graduation strategy for a trial reel (overrides.trialReel, migration 0070), or null for a normal reel. */
export function trialStrategy(mode: unknown): 'MANUAL' | 'SS_PERFORMANCE' | null {
  return mode === 'manual' ? 'MANUAL' : mode === 'auto' ? 'SS_PERFORMANCE' : null;
}

export class InstagramConnector implements Connector {
  private readonly http: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly canFindExisting = false;

  constructor(private readonly opts: InstagramConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return INSTAGRAM_CAPS; }

  // Sign-in needs the app's secret, which lives in the web app: see instagram-oauth.ts and the web app's
  // connect action. These two are not how accounts get connected.
  async connectUrl(): Promise<string> { throw new Error('Instagram sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Instagram sign-in ends in the web app.'); }

  /** Tokens are renewed by the session provider when a run first needs the account. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }

  /** The owner removes Own Your Post in Instagram's settings (Website permissions, Apps and websites). */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] { return validateTarget(INSTAGRAM_CAPS, target); }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Instagram as they are and cannot re-render them yet.'); }

  /** The limiter covers Instagram's daily posts from capabilities (50, the lower figure in Meta's pages). */
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const refuse = (code: string, ownerMessage: string, ownerAction: string): PublishResult =>
      ({ ok: false, error: { class: 'user_fixable', code: `instagram.${code}`, mayHavePublished: false, ownerMessage, ownerAction } });
    if (!media.length) return refuse('needs_media', 'Instagram posts need a photo or a video, and this post has neither.', 'Add one, then press Retry.');
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) return refuse('one_video', 'Own Your Post publishes one video on its own to Instagram, and this post has more.', 'Keep one video, or only photos, then press Retry.');
    if (media.length > CAROUSEL_MAX) return refuse('too_many_photos', `Own Your Post publishes up to ${CAROUSEL_MAX} photos to Instagram, and this post has ${media.length}.`, `Remove ${media.length - CAROUSEL_MAX}, then press Retry.`);

    let s: InstagramSession;
    let containerId: string;
    try {
      s = await this.opts.sessions(creds.accountId);
      const caption = lfOnly(target.caption) || undefined;
      const alts = altTexts(target.overrides.altText, media.length);
      const budget = { leftMs: READY_BUDGET_MS };
      if (videos) {
        // A trial reel goes to non-followers first; Instagram then shares it to followers when the owner says so
        // in the app (MANUAL) or when it does well (SS_PERFORMANCE). trial_params, added 2025-12-03.
        const trial = trialStrategy(target.overrides.trialReel);
        containerId = await this.createContainer(s, {
          media_type: 'REELS', video_url: media[0]!.url, caption, share_to_feed: true,
          ...(trial ? { trial_params: JSON.stringify({ graduation_strategy: trial }) } : {}),
        });
      } else if (media.length === 1) {
        containerId = await this.createContainer(s, { image_url: media[0]!.url, caption, alt_text: alts[0] });
      } else {
        // Make every item first so Instagram fetches the photos side by side, then wait for each in order.
        const items: string[] = [];
        for (const [i, m] of media.entries()) {
          items.push(await this.createContainer(s, { is_carousel_item: true, image_url: m.url, alt_text: alts[i] }));
        }
        for (const id of items) {
          if (!(await this.ready(s, id, budget))) throw new GraphError(503, null, null, 'ContainerNotReady', 'Instagram was still preparing the photos', true, new Headers());
        }
        containerId = await this.createContainer(s, { media_type: 'CAROUSEL', children: items.join(','), caption });
      }
      if (!(await this.ready(s, containerId, budget))) return { ok: true, platformPostId: CONTAINER + containerId, state: 'processing' };
    } catch (e) {
      return { ok: false, error: classifyMetaError(e, 'prepare', WHO, this.now()) };
    }
    try {
      const id = await this.publishContainer(s, containerId);
      // The post is up from here on. A failed lookup of its address must not turn that into a failure.
      const permalink = await this.permalink(s, id).catch(() => undefined);
      return { ok: true, platformPostId: id, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      const error = classifyMetaError(e, 'publish', WHO, this.now());
      return error.mayHavePublished ? { ok: true, platformPostId: CONTAINER + containerId, state: 'processing' } : { ok: false, error };
    }
  }

  private async createContainer(s: InstagramSession, params: Record<string, string | boolean | undefined>): Promise<string> {
    const out = await this.call<{ id?: unknown }>(`${V}/${s.userId}/media`, s, 'POST', params);
    if (typeof out?.id !== 'string' || !out.id) throw new GraphError(502, null, null, 'NoContainerId', 'Instagram did not take the photo or video', true, new Headers());
    return out.id;
  }

  private async publishContainer(s: InstagramSession, containerId: string): Promise<string> {
    const out = await this.call<{ id?: unknown }>(`${V}/${s.userId}/media_publish`, s, 'POST', { creation_id: containerId });
    // Anything but an id is an answer we cannot use, after a call that may have posted.
    if (typeof out?.id !== 'string' || !out.id) throw new Error('Instagram answered the publish call without a post id');
    return out.id;
  }

  private async containerStatus(s: InstagramSession, containerId: string): Promise<string> {
    const st = await this.call<{ status_code?: unknown }>(`${V}/${containerId}`, s, 'GET', { fields: 'status_code' });
    return typeof st?.status_code === 'string' ? st.status_code : '';
  }

  /** True once FINISHED; false when still being prepared after the waiting this run may do. Throws if it failed. */
  private async ready(s: InstagramSession, containerId: string, budget: { leftMs: number }): Promise<boolean> {
    for (let i = 0; ; i++) {
      const st = await this.containerStatus(s, containerId);
      if (st === 'FINISHED') return true;
      if (st === 'ERROR' || st === 'EXPIRED') throw containerFailed(st);
      const wait = READY_WAITS_MS[i];
      if (wait === undefined || wait > budget.leftMs) return false;
      budget.leftMs -= wait;
      await this.sleep(wait);
    }
  }

  private async permalink(s: InstagramSession, id: string): Promise<string | undefined> {
    const p = await this.call<MediaOut>(`${V}/${id}`, s, 'GET', { fields: 'id,permalink' });
    return typeof p?.permalink === 'string' && p.permalink ? p.permalink : undefined;
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      if (platformPostId.startsWith(CONTAINER)) return await this.finish(s, platformPostId.slice(CONTAINER.length));
      const permalink = await this.permalink(s, platformPostId);
      return { state: 'published', ...(permalink ? { permalink } : {}) };
    } catch (e) {
      if (isMissing(e)) return { state: 'not_found' };
      return { state: 'processing', error: classifyMetaError(e, 'read', WHO, this.now()) };
    }
  }

  /** Publishes a container whose publish call was not made, or whose answer was lost. */
  private async finish(s: InstagramSession, containerId: string): Promise<StatusResult> {
    const st = await this.containerStatus(s, containerId);
    // Already up, with the post's own id lost on the way back: recorded as published, without a link.
    if (st === 'PUBLISHED') return { state: 'published' };
    if (st === 'ERROR' || st === 'EXPIRED') return { state: 'failed', error: classifyMetaError(containerFailed(st), 'prepare', WHO, this.now()) };
    if (st !== 'FINISHED') return { state: 'processing' };
    let id: string;
    try {
      id = await this.publishContainer(s, containerId);
    } catch (e) {
      const error = classifyMetaError(e, 'publish', WHO, this.now());
      if (!error.mayHavePublished) {
        // Another run may have published it between the two calls above.
        if ((await this.containerStatus(s, containerId).catch(() => '')) === 'PUBLISHED') return { state: 'published' };
        return { state: 'failed', error };
      }
      return { state: 'processing', error };
    }
    const permalink = await this.permalink(s, id).catch(() => undefined);
    return { state: 'published', platformPostId: id, ...(permalink ? { permalink } : {}) };
  }

  /** Never publishes anything: a container only counts here once Instagram says it was published. */
  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    if (platformPostId.startsWith(CONTAINER)) {
      const s = await this.opts.sessions(creds.accountId);
      return (await this.containerStatus(s, platformPostId.slice(CONTAINER.length))) === 'PUBLISHED' ? {} : null;
    }
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('Instagram is not searched for a post that may already be up');
  }

  /**
   * Each post's numbers from its insights (needs instagram_manage_insights in the login configuration), or, when
   * Instagram refuses those, the like and comment counts on the post itself (instagram_basic only). A post Instagram no
   * longer has is left out. Rate limits and a dead sign-in are thrown: they stop the whole account for this run.
   * Never posts anything. docs/platforms/instagram.md, "Re-read 2026-12-02: post numbers".
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const ids = platformPostIds.filter((id) => !id.startsWith(CONTAINER));
    const out: Record<string, MetricValue[]> = {};
    if (!ids.length) return out;
    const s = await this.opts.sessions(creds.accountId);
    let insightsAllowed = true;
    for (const id of ids) {
      if (insightsAllowed) {
        try {
          const v = insightValues(await this.call<unknown>(`${V}/${id}/insights`, s, 'GET', { metric: IG_METRICS.join(',') }));
          out[id] = [
            { metric: 'views', value: v.get('views') ?? null, sourceField: 'views' },
            { metric: 'reach', value: v.get('reach') ?? null, sourceField: 'reach' },
            { metric: 'likes', value: v.get('likes') ?? null, sourceField: 'likes' },
            { metric: 'comments', value: v.get('comments') ?? null, sourceField: 'comments' },
            { metric: 'shares', value: sumOf(v, ['shares', 'reposts']), sourceField: 'shares+reposts' },
            { metric: 'saves', value: v.get('saved') ?? null, sourceField: 'saved' },
          ];
          continue;
        } catch (e) {
          if (isMissing(e)) continue;
          if (isPermissionRefusal(e)) insightsAllowed = false;
          else if (!isBadRequest(e)) throw e;
        }
      }
      try {
        const m = await this.call<{ like_count?: unknown; comments_count?: unknown }>(`${V}/${id}`, s, 'GET', { fields: 'like_count,comments_count' });
        out[id] = [
          { metric: 'likes', value: count(m?.like_count) ?? null, sourceField: 'like_count' },
          { metric: 'comments', value: count(m?.comments_count) ?? null, sourceField: 'comments_count' },
        ];
      } catch (e) {
        if (isMissing(e) || isBadRequest(e)) continue;
        throw e;
      }
    }
    return out;
  }

  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  async deletePost(): Promise<void> { throw new Error('Delete this post in the Instagram app.'); }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    return classifyRawMeta(raw, WHO, this.now());
  }

  private call<T>(path: string, s: InstagramSession, method: 'GET' | 'POST', params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return graph<T>(this.http, FACEBOOK_GRAPH, path, { method, token: s.accessToken, ...(params ? { params } : {}) });
  }
}

const containerFailed = (status: string) => (status === 'EXPIRED'
  ? new GraphError(400, 24, 2207008, 'ContainerError', 'the prepared post ran out', false, new Headers())
  : new GraphError(400, 100, null, 'ContainerError', 'the photo or video could not be prepared. Check its format, shape and length', false, new Headers()));
