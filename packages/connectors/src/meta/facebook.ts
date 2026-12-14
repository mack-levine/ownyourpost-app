// Facebook Page connector: words, one photo, several photos, or one Reel. Platform notes:
// docs/platforms/facebook-pages.md (re-read 2026-12-02). Words and one photo go up in a single call; several
// photos are uploaded unpublished and then put on one post; a Reel is started, fetched by Facebook from its
// signed address, and finished, after which Facebook prepares it and puts it up by itself. Facebook offers no
// idempotency key, a Reel may not be listed until it is prepared, and two posts may share their words, so an
// answer that was lost is never settled by searching: the engine hands it to a person (canFindExisting).
import { facebook_page as FACEBOOK_CAPS } from '../capabilities/facebook_page';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { classifyMetaError, type MetaPhase } from './errors';
import { FACEBOOK_GRAPH, graph, GraphError, META_VERSION } from './graph';
import { altTexts, classifyRawMeta, count, insightValues, isBadRequest, isMissing, isPermissionRefusal } from './shared';

const WHO = { prefix: 'facebook_page', label: 'Facebook' } as const;
const V = `/${META_VERSION}`;
export const FACEBOOK_UPLOAD = 'https://rupload.facebook.com';
/** Facebook fetches the whole video during this call. */
const UPLOAD_TIMEOUT_MS = 60_000;

export interface FacebookSession { pageId: string; accessToken: string }
export type FacebookSessionProvider = (accountId: string) => Promise<FacebookSession>;

export interface FacebookConnectorOptions {
  sessions: FacebookSessionProvider;
  fetch?: Fetch;
  now?: () => number;
}

interface PostOut { permalink_url?: unknown }
interface Phase { status?: unknown; publish_status?: unknown; error?: unknown }
interface VideoStatus { video_status?: unknown; uploading_phase?: Phase; processing_phase?: Phase; publishing_phase?: Phase }

interface Summary { summary?: { total_count?: unknown } }
/** Every reaction type together, and every comment including replies, without listing any of them. */
const POST_COUNTS = 'shares,reactions.limit(0).summary(total_count),comments.filter(stream).limit(0).summary(total_count)';
const VIDEO_COUNTS = 'reactions.limit(0).summary(total_count),comments.filter(stream).limit(0).summary(total_count)';

const PHOTOS_MAX = FACEBOOK_CAPS.postTypes.find((t) => t.type === 'carousel')!.media.max;
/** A post's id is <page>_<post>; a Reel's is the video's own number. */
const isVideoId = (id: string) => /^\d+$/.test(id);

export class FacebookPageConnector implements Connector {
  private readonly http: Fetch;
  private readonly now: () => number;
  readonly canFindExisting = false;

  constructor(private readonly opts: FacebookConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  capabilities(): PlatformCapabilities { return FACEBOOK_CAPS; }

  // Sign-in needs the app's secret, which lives in the web app: see facebook-oauth.ts and the web app's
  // connect action. These two are not how accounts get connected.
  async connectUrl(): Promise<string> { throw new Error('Facebook sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Facebook sign-in ends in the web app.'); }

  /** Page tokens have no expiration date. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }

  /** The owner removes Own Your Post in Facebook's settings (Business integrations). */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] { return validateTarget(FACEBOOK_CAPS, target); }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Facebook as they are and cannot re-render them yet.'); }

  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const refuse = (code: string, ownerMessage: string, ownerAction: string): PublishResult =>
      ({ ok: false, error: { class: 'user_fixable', code: `facebook_page.${code}`, mayHavePublished: false, ownerMessage, ownerAction } });
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) return refuse('one_video', 'Own Your Post publishes one video on its own to Facebook, and this post has more.', 'Keep one video, or only photos, then press Retry.');
    if (media.length > PHOTOS_MAX) return refuse('too_many_photos', `Own Your Post publishes up to ${PHOTOS_MAX} photos to Facebook, and this post has ${media.length}.`, `Remove ${media.length - PHOTOS_MAX}, then press Retry.`);

    let phase: MetaPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const text = lfOnly(target.caption) || undefined;
      const alts = altTexts(target.overrides.altText, media.length);
      if (videos) return await this.publishReel(s, media[0]!, text);
      let id: unknown;
      if (media.length === 1) {
        phase = 'publish';
        id = (await this.call<{ post_id?: unknown }>(`${V}/${s.pageId}/photos`, s, 'POST',
          { url: media[0]!.url, caption: text, alt_text_custom: alts[0] }))?.post_id;
      } else {
        const fields: Record<string, string | undefined> = { message: text };
        for (const [i, m] of media.entries()) {
          const up = await this.call<{ id?: unknown }>(`${V}/${s.pageId}/photos`, s, 'POST', { url: m.url, published: false, alt_text_custom: alts[i] });
          if (typeof up?.id !== 'string' || !up.id) throw new GraphError(502, null, null, 'NoPhotoId', 'Facebook did not take a photo', true, new Headers());
          fields[`attached_media[${i}]`] = JSON.stringify({ media_fbid: up.id });
        }
        phase = 'publish';
        id = (await this.call<{ id?: unknown }>(`${V}/${s.pageId}/feed`, s, 'POST', fields))?.id;
      }
      // The call went through, so an answer without a post id may have posted.
      if (typeof id !== 'string' || !id) throw new Error('Facebook answered without a post id');
      const permalink = await this.permalink(s, id).catch(() => undefined);
      return { ok: true, platformPostId: id, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      return { ok: false, error: classifyMetaError(e, phase, WHO, this.now()) };
    }
  }

  private async publishReel(s: FacebookSession, video: Rendition, text: string | undefined): Promise<PublishResult> {
    const start = await this.call<{ video_id?: unknown }>(`${V}/${s.pageId}/video_reels`, s, 'POST', { upload_phase: 'start' });
    const videoId = typeof start?.video_id === 'string' && isVideoId(start.video_id) ? start.video_id : null;
    if (!videoId) throw new GraphError(502, null, null, 'NoVideoId', 'Facebook did not start the video', true, new Headers());
    await this.upload(s, videoId, video.url);
    try {
      const done = await this.call<{ success?: unknown }>(`${V}/${s.pageId}/video_reels`, s, 'POST',
        { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: text });
      if (done?.success !== true) throw new Error('Facebook did not say whether it took the video');
    } catch (e) {
      return { ok: false, error: classifyMetaError(e, 'publish', WHO, this.now()) };
    }
    return { ok: true, platformPostId: videoId, state: 'processing' };
  }

  /** Asks Facebook to fetch the video from its signed address. Nothing is posted by this step. */
  private async upload(s: FacebookSession, videoId: string, url: string): Promise<void> {
    const res = await this.http(`${FACEBOOK_UPLOAD}/video-upload/${META_VERSION}/${videoId}`, {
      method: 'POST', headers: { authorization: `OAuth ${s.accessToken}`, file_url: url }, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    let body: { success?: unknown; debug_info?: { message?: unknown } } | undefined;
    try { body = JSON.parse(await res.text()) as typeof body; } catch { body = undefined; }
    if (res.ok && body?.success === true) return;
    const why = typeof body?.debug_info?.message === 'string' ? body.debug_info.message : 'the video could not be fetched';
    throw new GraphError(res.status, null, null, 'UploadError', why, res.status >= 500 || res.ok, res.headers);
  }

  private async permalink(s: FacebookSession, id: string): Promise<string | undefined> {
    const p = await this.call<PostOut>(`${V}/${id}`, s, 'GET', { fields: 'id,permalink_url' });
    const u = p?.permalink_url;
    if (typeof u !== 'string' || !u) return undefined;
    // Videos answer with a path.
    return u.startsWith('/') ? `https://www.facebook.com${u}` : u.startsWith('https://') ? u : undefined;
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      if (!isVideoId(platformPostId)) {
        const permalink = await this.permalink(s, platformPostId);
        return { state: 'published', ...(permalink ? { permalink } : {}) };
      }
      const out = await this.call<{ status?: VideoStatus }>(`${V}/${platformPostId}`, s, 'GET', { fields: 'status' });
      const st = out?.status ?? {};
      if (st.publishing_phase?.publish_status === 'published') {
        const permalink = await this.permalink(s, platformPostId).catch(() => undefined);
        return { state: 'published', ...(permalink ? { permalink } : {}) };
      }
      const phases = [st.uploading_phase, st.processing_phase, st.publishing_phase];
      const bad = ['error', 'expired', 'upload_failed'].includes(String(st.video_status))
        || phases.some((p) => p?.status === 'error') || st.publishing_phase?.publish_status === 'error';
      if (bad) {
        const why = phases.map((p) => (p?.error as { message?: unknown } | undefined)?.message).find((m): m is string => typeof m === 'string' && !!m);
        return { state: 'failed', error: {
          class: 'user_fixable', code: 'facebook_page.video_refused', mayHavePublished: false,
          ownerMessage: `Facebook could not use this video${why ? `: ${why}` : '.'}`, ownerAction: 'Check its shape and length, edit the post, then press Retry.',
        } };
      }
      return { state: 'processing' };
    } catch (e) {
      if (isMissing(e)) return { state: 'not_found' };
      return { state: 'processing', error: classifyMetaError(e, 'read', WHO, this.now()) };
    }
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('Facebook is not searched for a post that may already be up');
  }

  /**
   * Reactions, comments and shares from the post itself (pages_read_engagement), and views and reach from its
   * insights (read_insights) when Facebook allows them. A Reel has reactions and comments only: its insights need
   * a permission Own Your Post does not ask for. A post Facebook no longer has is left out. Never posts anything.
   * docs/platforms/facebook-pages.md, "Re-read 2026-12-02: post numbers".
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const out: Record<string, MetricValue[]> = {};
    if (!platformPostIds.length) return out;
    const s = await this.opts.sessions(creds.accountId);
    let insightsAllowed = true;
    for (const id of platformPostIds) {
      const video = isVideoId(id);
      let node: { shares?: { count?: unknown }; reactions?: Summary; comments?: Summary };
      try {
        node = await this.call(`${V}/${id}`, s, 'GET', { fields: video ? VIDEO_COUNTS : POST_COUNTS });
      } catch (e) {
        if (isMissing(e) || isBadRequest(e)) continue;
        throw e;
      }
      const numbers: MetricValue[] = [
        { metric: 'likes', value: count(node?.reactions?.summary?.total_count) ?? null, sourceField: 'reactions.summary.total_count' },
        { metric: 'comments', value: count(node?.comments?.summary?.total_count) ?? null, sourceField: 'comments.summary.total_count' },
      ];
      if (!video) numbers.push({ metric: 'shares', value: count(node?.shares?.count) ?? null, sourceField: 'shares.count' });
      if (!video && insightsAllowed) {
        try {
          const v = insightValues(await this.call<unknown>(`${V}/${id}/insights`, s, 'GET', { metric: 'post_media_view,post_total_media_view_unique' }));
          numbers.push(
            { metric: 'views', value: v.get('post_media_view') ?? null, sourceField: 'post_media_view' },
            { metric: 'reach', value: v.get('post_total_media_view_unique') ?? null, sourceField: 'post_total_media_view_unique' },
          );
        } catch (e) {
          if (isPermissionRefusal(e)) insightsAllowed = false;
          else if (!isMissing(e) && !isBadRequest(e)) throw e;
        }
      }
      out[id] = numbers;
    }
    return out;
  }

  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /**
   * DELETE /{page-post-id} with the Page token (pages_manage_posts): docs/platforms/facebook-pages.md, re-read
   * 2026-12-14. Facebook documents no delete for a Reel (a video id), so that is left to the owner on Facebook.
   * Any refusal is thrown, even one that may mean the post is already gone: Graph's "does not exist" answer
   * (code 100, subcode 33) also comes back for a missing permission, so the owner checks on Facebook and marks it.
   */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    if (isVideoId(platformPostId)) throw new Error('Delete this Reel on Facebook.');
    const s = await this.opts.sessions(creds.accountId);
    const out = await this.call<{ success?: unknown }>(`${V}/${platformPostId}`, s, 'DELETE');
    if (out?.success !== true) throw new Error('Facebook did not say the post was deleted.');
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    return classifyRawMeta(raw, WHO, this.now());
  }

  private call<T>(path: string, s: FacebookSession, method: 'GET' | 'POST' | 'DELETE', params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return graph<T>(this.http, FACEBOOK_GRAPH, path, { method, token: s.accessToken, ...(params ? { params } : {}) });
  }
}
