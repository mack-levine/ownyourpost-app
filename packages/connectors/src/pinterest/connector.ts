// Pinterest connector: one photo or one video as a Pin, on the board the owner picked for that post.
// Platform notes: docs/platforms/pinterest.md (re-read 2026-12-14 against the official OpenAPI spec 5.32.0).
// A photo is one call (POST /v5/pins with the photo's signed address). A video is registered (POST /v5/media),
// uploaded to the address Pinterest gives, waited for until Pinterest has processed it, then made into a Pin.
// Pinterest has no idempotency key and its Pin lists are restricted for newer apps, so a lost answer goes to a
// person instead of being searched for (canFindExisting).
// Pinterest's guidelines allow scheduling only Pins the person chose one by one. The composer records that choice
// (overrides.consentGiven, set with the board); a post without it is never sent.
import { pinterest as PINTEREST_CAPS } from '../capabilities/pinterest';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import { altTexts } from '../meta/shared';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { ApiError, fileName, kindForStatus, platformError, readMedia, refusal, type ApiPhase, type Who } from '../webapi';
import { pinterestApi, type PinterestCall } from './api';

const WHO: Who = { prefix: 'pinterest', label: 'Pinterest' };
const BOARD_ID = /^\d{1,30}$/;

export interface PinterestSession { accessToken: string }
export type PinterestSessionProvider = (accountId: string) => Promise<PinterestSession>;

export interface PinterestConnectorOptions {
  sessions: PinterestSessionProvider;
  /** Reaches Pinterest and its video upload address. */
  fetch?: Fetch;
  /** Reads Own Your Post's own photos and videos. Defaults to `fetch`. */
  mediaFetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a video may take to be processed before the run gives up and tries later. */
  mediaWaitMs?: number;
  pollMs?: number;
}

/** The Pin's own page. */
export const pinUrl = (id: string) => `https://www.pinterest.com/pin/${id}/`;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export class PinterestConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly canFindExisting = false;

  constructor(private readonly opts: PinterestConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return PINTEREST_CAPS; }

  // Sign-in needs the app's secret and the sealing key, so it lives in the web app (oauth.ts and the Accounts page).
  async connectUrl(): Promise<string> { throw new Error('Pinterest sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Pinterest sign-in ends in the web app.'); }
  /** The session provider renews the token when it is used. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  /** The owner removes Own Your Post in Pinterest's settings, under Security and logins, Apps. */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] {
    const out = validateTarget(PINTEREST_CAPS, target);
    if (target.postType === 'pin' && !BOARD_ID.test(str(target.overrides.boardId))) {
      out.push({ code: 'pinterest.board_missing', severity: 'error', field: 'overrides.boardId', message: 'Pick the Pinterest board this Pin goes on.' });
    }
    const link = str(target.overrides.link);
    if (link && !/^https:\/\/\S+$/.test(link)) {
      out.push({ code: 'pinterest.bad_link', severity: 'error', field: 'overrides.link', message: 'The Pin’s link must be a full web address starting with https://.' });
    }
    return out;
  }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Pinterest as they are.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const o = target.overrides ?? {};
    if (target.postType !== 'pin' || target.media.length !== 1) {
      return { ok: false, error: refusal(WHO, 'one_item', 'Own Your Post posts one photo or one video as a Pin, and this post has a different number.', 'Keep one photo or one video, then press Retry.') };
    }
    const boardId = str(o.boardId);
    if (!BOARD_ID.test(boardId)) {
      return { ok: false, error: refusal(WHO, 'board_missing', 'This Pin has no board picked.', 'Edit the post, pick a board, then press Retry.') };
    }
    if (o.consentGiven !== true) {
      return { ok: false, error: refusal(WHO, 'not_chosen', 'Pinterest only allows Pins a person picked one by one, and nobody has picked this one yet.', 'Open the post, pick its board, save it, then press Retry.') };
    }
    const m = target.media[0]!;
    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const video = mediaKind(m.mime) === 'video';
      const mediaSource = video
        // unverified: Pinterest's guide asks for a cover; the spec also takes a key frame time, used here.
        ? { source_type: 'video_id', media_id: await this.uploadVideo(s, m), cover_image_key_frame_time: 1 }
        : { source_type: 'image_url', url: m.url };
      const pin: Record<string, unknown> = { board_id: boardId, media_source: mediaSource };
      const title = str(o.title);
      const description = lfOnly(target.caption).trim();
      const link = str(o.link);
      const [alt] = altTexts(o.altText, 1);
      if (title) pin.title = title;
      if (description) pin.description = description;
      if (link) pin.link = link;
      if (alt) pin.alt_text = alt.slice(0, 500);
      // The owner's own choice on this post only; never set by Own Your Post.
      if (target.disclosure?.ai_disclosures === true) pin.ai_disclosures = { values: ['AI_MODIFIED'] };

      phase = 'publish';
      const { body } = await this.call<{ id?: unknown }>(s, '/pins', { json: pin });
      // The call went through, so an answer without an id may still have posted.
      if (typeof body?.id !== 'string' || !body.id) throw new Error('Pinterest answered without a Pin id');
      return { ok: true, platformPostId: body.id, permalink: pinUrl(body.id), state: 'published' };
    } catch (e) {
      return { ok: false, error: platformError(e, phase, WHO) };
    }
  }

  /** Registers, uploads and waits for one video. Nothing is posted by this step. */
  private async uploadVideo(s: PinterestSession, m: Rendition): Promise<string> {
    const reg = await this.call<{ media_id?: unknown; upload_url?: unknown; upload_parameters?: Record<string, unknown> }>(s, '/media', { json: { media_type: 'video' } });
    const id = reg.body?.media_id;
    const url = reg.body?.upload_url;
    if (typeof id !== 'string' || !id || typeof url !== 'string' || !url.startsWith('https://')) {
      throw new ApiError(502, 'no_upload', 'Pinterest did not give an address to upload the video to', 'server');
    }
    const form = new FormData();
    for (const [k, v] of Object.entries(reg.body.upload_parameters ?? {})) if (typeof v === 'string') form.set(k, v);
    form.set('file', await readMedia(this.media, m), fileName(m, 0));
    const up = await this.http(url, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(300_000) });
    if (!up.ok) throw new ApiError(up.status, `upload_${up.status}`, 'the video upload was refused', up.status >= 500 ? 'server' : kindForStatus(up.status));

    const deadline = this.now() + (this.opts.mediaWaitMs ?? 120_000);
    while (this.now() < deadline) {
      await this.sleep(this.opts.pollMs ?? 3_000);
      const st = await this.call<{ status?: unknown }>(s, `/media/${encodeURIComponent(id)}`);
      if (st.body?.status === 'succeeded') return id;
      if (st.body?.status === 'failed') throw new ApiError(400, 'media_failed', 'Pinterest could not process the video', 'invalid');
    }
    // shortcut: the media id is not kept, so a retry uploads the video again; keep it on the target if videos
    // regularly take Pinterest longer than the wait (the Pin's board and words are not on Pinterest's side yet).
    throw new ApiError(503, 'media_not_ready', 'the video was still being processed', 'server');
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      const { body } = await this.call<{ id?: unknown }>(s, `/pins/${encodeURIComponent(platformPostId)}`);
      if (body?.id !== platformPostId) return { state: 'processing' };
      return { state: 'published', permalink: pinUrl(platformPostId) };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { state: 'not_found' };
      return { state: 'processing', error: platformError(e, 'read', WHO) };
    }
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('Pinterest is not searched for a Pin that may already be up');
  }

  /**
   * GET /v5/pins/{pin_id}/analytics (pins:read) per Pin, for the last 90 days, the longest range Pinterest gives
   * (docs/platforms/pinterest.md).
   * IMPRESSION and SAVE come from summary_metrics, TOTAL_COMMENTS and TOTAL_REACTIONS from lifetime_metrics.
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const s = await this.opts.sessions(creds.accountId);
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const now = this.now();
    // 90 days back is the furthest Pinterest allows. results_due stops reading Pins before they turn 90 days old
    // (migration 0058), so the range always starts before the Pin went up and its totals are never cut short.
    const query = { start_date: day(now - 90 * 86_400_000), end_date: day(now), metric_types: 'IMPRESSION,SAVE,TOTAL_COMMENTS,TOTAL_REACTIONS' };
    const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
    const out: Record<string, MetricValue[]> = {};
    for (const id of platformPostIds) {
      type Group = { summary_metrics?: Record<string, number>; lifetime_metrics?: Record<string, number> };
      let body: Record<string, Group>;
      try {
        body = (await this.call<typeof body>(s, `/pins/${encodeURIComponent(id)}/analytics`, { query })).body ?? {};
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) continue;
        throw e;
      }
      // Unsplit, the one group is "ALL".
      const g = body.ALL ?? (Object.keys(body).length === 1 ? Object.values(body)[0] : undefined);
      if (!g) continue;
      out[id] = [
        { metric: 'views', value: n(g.summary_metrics?.IMPRESSION), sourceField: 'IMPRESSION' },
        { metric: 'saves', value: n(g.summary_metrics?.SAVE), sourceField: 'SAVE' },
        { metric: 'comments', value: n(g.lifetime_metrics?.TOTAL_COMMENTS), sourceField: 'TOTAL_COMMENTS' },
        { metric: 'likes', value: n(g.lifetime_metrics?.TOTAL_REACTIONS), sourceField: 'TOTAL_REACTIONS' },
      ];
    }
    return out;
  }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /** DELETE /v5/pins/{pin_id} (pins:write, which sign-in asks for). A Pin already gone counts as deleted. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const s = await this.opts.sessions(creds.accountId);
    try {
      await this.call(s, `/pins/${encodeURIComponent(platformPostId)}`, { method: 'DELETE' });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return platformError(raw.thrown, 'publish', WHO);
    const b = (raw.body ?? {}) as { message?: unknown };
    const message = typeof b.message === 'string' ? b.message : '';
    return platformError(new ApiError(raw.status ?? 0, String(raw.status ?? 0), message, kindForStatus(raw.status ?? 0)), 'prepare', WHO);
  }

  private call<T>(s: PinterestSession, path: string, call: Omit<PinterestCall, 'token'> = {}) {
    return pinterestApi<T>(this.http, path, { ...call, token: s.accessToken }, this.now());
  }
}
