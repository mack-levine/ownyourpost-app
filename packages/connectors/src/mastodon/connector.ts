// Mastodon connector: words, 1 to 4 photos, or one video. Platform notes: docs/platforms/mastodon.md
// (2026-12-02). Each photo or video is uploaded first (POST /api/v2/media) and waited for until the server
// has prepared it; nothing is public until the status is made, in one call, with the engine's key as
// Idempotency-Key so a resend inside an hour returns the same post. A lost answer is still handed to a
// person: the engine never resends an answer that may have posted, and Mastodon gives the words back as HTML,
// so searching for them is unreliable (canFindExisting).
import { mastodon as MASTODON_CAPS } from '../capabilities/mastodon';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import { altTexts } from '../meta/shared';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, replyRef, validateTarget } from '../validate';
import { ApiError, fileName, kindForStatus, platformError, readMedia, refusal, type ApiPhase, type Who } from '../webapi';
import { mastodonApi, type MastodonCall } from './api';

const WHO: Who = { prefix: 'mastodon', label: 'Mastodon' };
const PHOTOS_MAX = MASTODON_CAPS.postTypes.find((t) => t.type === 'feed_image')!.media.max;

export interface MastodonSession { /** "https://<server>" */ instance: string; accessToken: string }
export type MastodonSessionProvider = (accountId: string) => Promise<MastodonSession>;

export interface MastodonConnectorOptions {
  sessions: MastodonSessionProvider;
  /** Reaches the account's server. The web app passes one that only reaches public addresses. */
  fetch?: Fetch;
  /** Reads Own Your Post's own photos and videos. Defaults to `fetch`. */
  mediaFetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a video may take to be prepared before the run gives up and tries later. */
  mediaWaitMs?: number;
  pollMs?: number;
}

interface StatusOut { id?: unknown; url?: unknown; uri?: unknown }
interface MediaOut { id?: unknown; url?: unknown }

export class MastodonConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly canFindExisting = false;

  constructor(private readonly opts: MastodonConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return MASTODON_CAPS; }

  // Sign-in registers Own Your Post on the owner's server and needs the app's sealing key, so it lives in the
  // web app (oauth.ts and the Accounts page's connect action).
  async connectUrl(): Promise<string> { throw new Error('Mastodon sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Mastodon sign-in ends in the web app.'); }

  /** Mastodon documents no end date for a token. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }

  /** The owner removes Own Your Post on their server (Preferences, Account, Authorized apps). */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] { return validateTarget(MASTODON_CAPS, target); }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Mastodon as they are.'); }

  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput, idempotencyKey: string): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_video', 'Mastodon takes one video on its own, and this post has more with it.', 'Keep one video, or only photos, then press Retry.') };
    }
    if (media.length > PHOTOS_MAX) {
      return { ok: false, error: refusal(WHO, 'too_many_photos', `Mastodon takes up to ${PHOTOS_MAX} photos in a post, and this one has ${media.length}.`, `Remove ${media.length - PHOTOS_MAX}, then press Retry.`) };
    }
    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const alts = altTexts(target.overrides.altText, media.length);
      const ids: string[] = [];
      for (const [i, m] of media.entries()) ids.push(await this.upload(s, m, i, alts[i]));

      const form = new URLSearchParams();
      const text = lfOnly(target.caption).trim();
      if (text) form.set('status', text);
      for (const id of ids) form.append('media_ids[]', id);
      const replyTo = replyRef(target.overrides.replyTo); // a later part of a thread
      if (replyTo) form.set('in_reply_to_id', replyTo.id);
      // No visibility is sent, so the account's own default (public, unlisted or followers only) applies.
      phase = 'publish';
      const { body } = await this.call<StatusOut>(s, '/api/v1/statuses', { form, headers: { 'idempotency-key': idempotencyKey } });
      // The call went through, so an answer without an id may still have posted.
      if (typeof body?.id !== 'string' || !body.id) throw new Error('Mastodon answered without a post id');
      const permalink = linkOf(body);
      return { ok: true, platformPostId: body.id, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      return { ok: false, error: platformError(e, phase, WHO) };
    }
  }

  /** Uploads one file and waits until the server has prepared it. Nothing is posted by this step. */
  private async upload(s: MastodonSession, m: Rendition, i: number, alt: string | undefined): Promise<string> {
    const form = new FormData();
    form.set('file', await readMedia(this.media, m), fileName(m, i));
    if (alt) form.set('description', alt);
    const up = await this.call<MediaOut>(s, '/api/v2/media', { form, timeoutMs: 180_000 });
    const id = up.body?.id;
    if (typeof id !== 'string' || !id) throw new ApiError(502, 'no_media_id', 'Mastodon did not take a file', 'server');
    if (up.status === 200 && typeof up.body.url === 'string') return id;

    const deadline = this.now() + (this.opts.mediaWaitMs ?? 60_000);
    while (this.now() < deadline) {
      await this.sleep(this.opts.pollMs ?? 2_000);
      const st = await this.call<MediaOut>(s, `/api/v1/media/${encodeURIComponent(id)}`);
      if (st.status === 200 && typeof st.body?.url === 'string') return id;
    }
    throw new ApiError(503, 'media_not_ready', 'the video was still being prepared', 'server');
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      const { body } = await this.call<StatusOut>(s, `/api/v1/statuses/${encodeURIComponent(platformPostId)}`);
      // Only an answer about this very post is proof it is up.
      if (body?.id !== platformPostId) return { state: 'processing' };
      const permalink = linkOf(body);
      return { state: 'published', ...(permalink ? { permalink } : {}) };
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
    throw new Error('Mastodon is not searched for a post that may already be up');
  }

  /**
   * GET /api/v1/statuses/:id (read:statuses) per post: favourites_count, replies_count and reblogs_count on the
   * Status entity (docs/platforms/mastodon.md). A post that is gone gives no numbers.
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const s = await this.opts.sessions(creds.accountId);
    const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
    const out: Record<string, MetricValue[]> = {};
    for (const id of platformPostIds) {
      let st: { favourites_count?: number; replies_count?: number; reblogs_count?: number };
      try {
        st = (await this.call<typeof st>(s, `/api/v1/statuses/${encodeURIComponent(id)}`)).body ?? {};
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) continue;
        throw e;
      }
      out[id] = [
        { metric: 'likes', value: n(st.favourites_count), sourceField: 'favourites_count' },
        { metric: 'comments', value: n(st.replies_count), sourceField: 'replies_count' },
        { metric: 'shares', value: n(st.reblogs_count), sourceField: 'reblogs_count' },
      ];
    }
    return out;
  }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /** DELETE /api/v1/statuses/:id (write:statuses). A post that is already gone counts as deleted. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const s = await this.opts.sessions(creds.accountId);
    try {
      await this.call(s, `/api/v1/statuses/${encodeURIComponent(platformPostId)}`, { method: 'DELETE' });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return platformError(raw.thrown, 'publish', WHO);
    const b = (raw.body ?? {}) as { error?: unknown };
    const message = typeof b.error === 'string' ? b.error : '';
    return platformError(new ApiError(raw.status ?? 0, String(raw.status ?? 0), message, kindForStatus(raw.status ?? 0)), 'prepare', WHO);
  }

  private call<T>(s: MastodonSession, path: string, call: Omit<MastodonCall, 'token'> = {}) {
    return mastodonApi<T>(this.http, s.instance, path, { ...call, token: s.accessToken }, this.now());
  }
}

/** The post's web address: `url`, or `uri` when that is a web address. */
function linkOf(b: StatusOut | undefined): string | undefined {
  for (const v of [b?.url, b?.uri]) if (typeof v === 'string' && v.startsWith('https://')) return v;
  return undefined;
}
