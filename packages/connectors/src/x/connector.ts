// X connector: words, up to 4 photos, or one video. Platform notes: docs/platforms/x.md (re-read 2026-12-14).
// X charges for every post, so each publish first asks the spend guard for one post out of this month's cap;
// with no cap set, nothing is sent. Photos go up in one call (POST /2/media/upload), a video in pieces
// (initialize, append, finalize, then a status wait), alt text through POST /2/media/metadata, and the post
// itself is POST /2/tweets. X has no idempotency key and searching costs money, so a lost answer is handed to a
// person (canFindExisting). Reads cost money too ($0.005 a post): nothing reads a post back after posting, and
// numbers are read only on X's short schedule in migration 0069 (1 day and 7 days after a post went out).
import { x as X_CAPS } from '../capabilities/x';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import { altTexts } from '../meta/shared';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, replyRef, validateTarget } from '../validate';
import {
  API_TIMEOUT_MS, ApiError, kindForStatus, platformError, readBody, readMedia, refusal, retryAfterHeader, type ApiPhase, type Who,
} from '../webapi';
import { X_API } from './oauth';

const WHO: Who = { prefix: 'x', label: 'X' };
const PHOTOS_MAX = X_CAPS.postTypes.find((t) => t.type === 'feed_image')!.media.max;
const SEGMENT_BYTES = 4 * 1024 * 1024; // X allows 8 MB a piece

export interface XSession { userId: string; username: string; accessToken: string }
export type XSessionProvider = (accountId: string) => Promise<XSession>;

/** This month's X post cap. reserve() takes one post out of it; release() gives it back when nothing reached X's post call. */
export interface XSpendGuard {
  reserve(): Promise<{ ok: true; month: string } | { ok: false; cap: number }>;
  /** Gives back a post reserved in `month`; does nothing once that month has ended. */
  release(month: string): Promise<void>;
}

export interface XConnectorOptions {
  sessions: XSessionProvider;
  spend: XSpendGuard;
  fetch?: Fetch;
  /** Reads Own Your Post's own photos and videos. Defaults to `fetch`. */
  mediaFetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a video may take to be prepared before the run gives up and tries later. */
  mediaWaitMs?: number;
}

interface XCall { method?: 'GET' | 'POST' | 'DELETE'; json?: unknown; form?: FormData; timeoutMs?: number }
interface MediaOut { data?: { id?: unknown; processing_info?: { state?: unknown; check_after_secs?: unknown } } }

/** One call to X's API. A refusal becomes an ApiError; 402 (no credit) and a spending-cap 429 get their own codes. */
async function xApi<T>(http: Fetch, token: string, path: string, call: XCall, now: number): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (call.json !== undefined) headers['content-type'] = 'application/json';
  const res = await http(`${X_API}${path}`, {
    method: call.method ?? (call.json !== undefined || call.form ? 'POST' : 'GET'),
    headers,
    ...(call.json !== undefined ? { body: JSON.stringify(call.json) } : call.form ? { body: call.form } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(call.timeoutMs ?? API_TIMEOUT_MS),
  });
  const body = await readBody(res);
  if (!res.ok) {
    const b = (body ?? {}) as { title?: unknown; detail?: unknown; cap?: unknown; errors?: { message?: unknown; cap?: unknown }[] };
    const first = Array.isArray(b.errors) ? b.errors[0] : undefined;
    const message = [b.detail, first?.message, b.title].find((v): v is string => typeof v === 'string') ?? '';
    const usageCap = res.status === 429 && (typeof b.cap === 'number' || typeof first?.cap === 'number');
    const code = res.status === 402 ? 'payment_required' : usageCap ? 'usage_cap' : typeof b.title === 'string' ? b.title : `HTTP ${res.status}`;
    throw new ApiError(res.status, code, message, kindForStatus(res.status), res.status === 429 && !usageCap ? rateWait(res.headers, now) : undefined);
  }
  return body as T;
}

/** Retry-After, or x-rate-limit-reset (epoch seconds). */
function rateWait(headers: Headers, now: number): number | undefined {
  const ra = retryAfterHeader(headers, now);
  if (ra !== undefined) return ra;
  const reset = Number(headers.get('x-rate-limit-reset'));
  return Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - now) : undefined;
}

/** X's refusals, in the owner's words. A 403 is shown as it is and never retried on its own. */
export function xError(e: unknown, phase: ApiPhase): PlatformError {
  if (e instanceof ApiError) {
    const said = e.message && e.message !== e.code ? ` X said: ${e.message}` : '';
    const err = (code: string, ownerMessage: string, ownerAction: string): PlatformError =>
      ({ class: 'user_fixable', code: `x.${code}`, platformCode: e.code || String(e.status), ownerMessage, ownerAction, mayHavePublished: false });
    if (e.status === 402 || e.code === 'payment_required') {
      return err('out_of_credit', `X says this site's X developer account has no credit left, so nothing was posted.${said}`, 'Ask the person who runs this site to add credit on X, then press Retry.');
    }
    if (e.code === 'usage_cap') {
      return err('usage_cap', `X's own spending limit for this site is used up, so nothing was posted.${said}`, 'Ask the person who runs this site to raise the limit on X, then press Retry.');
    }
    if (e.status === 403) {
      return err('forbidden', `X refused this post (403).${said || ' X gave no reason.'}`,
        'Check the words are not a repeat of an earlier post. If X gave no reason, X has been refusing some pay-per-use apps without saying why: ask the person who runs this site, then press Retry.');
    }
  }
  return platformError(e, phase, WHO);
}

export class XConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly canFindExisting = false;

  constructor(private readonly opts: XConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return X_CAPS; }

  // Sign-in needs the app's sealing key and the site's return address, so it lives in the web app.
  async connectUrl(): Promise<string> { throw new Error('X sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('X sign-in ends in the web app.'); }
  async refresh(): Promise<{ expiresAt?: string }> { return {}; } // renewed by the session provider before each run
  /** The owner removes Own Your Post on X (Settings, Security and account access, Apps and sessions). */
  async revoke(): Promise<void> {}

  // 280 unless the account has its own limit (overrides.captionMax: X Premium, read at sign-in or set by the owner).
  validate(target: TargetInput): ValidationResult[] {
    return validateTarget(X_CAPS, target);
  }
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to X as they are.'); }
  async readQuota() { return []; }

  // X takes no idempotency key; the engine never resends a post that may be up (canFindExisting).
  async publish(creds: AccountCredentials, target: TargetInput, _idempotencyKey?: string): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_video', 'X takes one video on its own, and this post has more with it.', 'Keep one video, or only photos, then press Retry.') };
    }
    if (media.length > 1 && media.some((m) => m.mime === 'image/gif')) {
      return { ok: false, error: refusal(WHO, 'one_gif', 'X takes one GIF on its own, and this post has more with it.', 'Keep the GIF alone, or only photos, then press Retry.') };
    }
    if (media.length > PHOTOS_MAX) {
      return { ok: false, error: refusal(WHO, 'too_many_photos', `X takes up to ${PHOTOS_MAX} photos in a post, and this one has ${media.length}.`, `Remove ${media.length - PHOTOS_MAX}, then press Retry.`) };
    }
    const text = lfOnly(target.caption).trim();
    if (!text && !media.length) {
      return { ok: false, error: refusal(WHO, 'empty', 'This X post has no words and no photo or video.', 'Add something to post, then press Retry.') };
    }
    let phase: ApiPhase = 'prepare';
    let reserved: string | null = null;
    let billed = false;
    try {
      const s = await this.opts.sessions(creds.accountId);
      const r = await this.opts.spend.reserve();
      if (!r.ok) {
        return { ok: false, error: refusal(WHO, 'monthly_cap',
          r.cap > 0
            ? `This site's limit of ${r.cap} X posts this month is used up, so this post was not sent and nothing was charged.`
            : 'Posting to X is switched off on this site (its monthly X post limit is 0), so this post was not sent and nothing was charged.',
          r.cap > 0 ? 'Wait for next month, or ask the person who runs this site to raise the limit, then press Retry.' : 'Ask the person who runs this site to turn X posting back on, then press Retry.') };
      }
      reserved = r.month;

      const alts = altTexts(target.overrides.altText, media.length);
      const ids: string[] = [];
      for (const m of media) ids.push(await this.upload(s, m));
      // Alt text is billed per call, so once one is sent the reservation is kept whatever happens next.
      for (const [i, id] of ids.entries()) {
        const alt = alts[i];
        if (!alt) continue;
        billed = true;
        await xApi(this.http, s.accessToken, '/2/media/metadata', { json: { id, metadata: { alt_text: { text: alt.slice(0, 1000) } } } }, this.now());
      }

      const body: Record<string, unknown> = {};
      if (text) body.text = text;
      if (ids.length) body.media = { media_ids: ids };
      // A later part of a thread answers the part before it.
      const replyTo = replyRef(target.overrides.replyTo);
      if (replyTo) body.reply = { in_reply_to_tweet_id: replyTo.id };
      // Owner-only, off unless the owner ticked it on this post.
      if (X_CAPS.disclosureField && target.disclosure?.[X_CAPS.disclosureField] === true) body[X_CAPS.disclosureField] = true;
      phase = 'publish';
      const out = await xApi<{ data?: { id?: unknown } }>(this.http, s.accessToken, '/2/tweets', { json: body }, this.now());
      const id = out?.data?.id;
      if (typeof id !== 'string' || !id) throw new Error('X answered without a post id');
      return { ok: true, platformPostId: id, permalink: `https://x.com/${encodeURIComponent(s.username)}/status/${id}`, state: 'published' };
    } catch (e) {
      // Nothing reached X's post call, so this post was not charged: hand the reservation back.
      if (reserved && !billed && phase === 'prepare') await this.opts.spend.release(reserved).catch(() => undefined);
      return { ok: false, error: xError(e, phase) };
    }
  }

  /** Uploads one file and waits until X has prepared it. Nothing is posted by this step. */
  private async upload(s: XSession, m: Rendition): Promise<string> {
    const blob = await readMedia(this.media, m);
    const call = <T>(path: string, c: XCall) => xApi<T>(this.http, s.accessToken, path, c, this.now());
    let out: MediaOut;
    if (mediaKind(m.mime) === 'video') {
      const init = await call<MediaOut>('/2/media/upload/initialize', { json: { media_type: m.mime, total_bytes: blob.size, media_category: 'tweet_video' } });
      const id = mediaId(init);
      for (let i = 0, at = 0; at < blob.size; i++, at += SEGMENT_BYTES) {
        const form = new FormData();
        form.set('segment_index', String(i));
        form.set('media', blob.slice(at, at + SEGMENT_BYTES), 'segment');
        await call(`/2/media/upload/${id}/append`, { form, timeoutMs: 120_000 });
      }
      out = await call<MediaOut>(`/2/media/upload/${id}/finalize`, { method: 'POST' });
    } else {
      const form = new FormData();
      form.set('media', blob, 'photo');
      form.set('media_category', m.mime === 'image/gif' ? 'tweet_gif' : 'tweet_image');
      out = await call<MediaOut>('/2/media/upload', { form, timeoutMs: 120_000 });
    }
    const id = mediaId(out);
    await this.waitReady(s, id, out);
    return id;
  }

  private async waitReady(s: XSession, id: string, out: MediaOut): Promise<void> {
    const deadline = this.now() + (this.opts.mediaWaitMs ?? 90_000);
    let info = out.data?.processing_info;
    while (info) {
      if (info.state === 'succeeded') return;
      if (info.state === 'failed') throw new ApiError(400, 'media_failed', 'X could not process the video', 'invalid');
      if (this.now() >= deadline) throw new ApiError(503, 'media_not_ready', 'the video was still being prepared', 'server');
      const wait = typeof info.check_after_secs === 'number' && info.check_after_secs > 0 ? info.check_after_secs * 1000 : 2_000;
      await this.sleep(Math.min(wait, 10_000));
      const st = await xApi<MediaOut>(this.http, s.accessToken, `/2/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, {}, this.now());
      info = st.data?.processing_info;
    }
  }

  // Every read is billed, so a post is taken as up once X answers its post call with the post's id.
  async getStatus(): Promise<StatusResult> { return { state: 'not_found' }; }
  async readBack(): Promise<{ permalink?: string } | null> { return null; }
  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('X is not searched for a post that may already be up');
  }
  /**
   * GET /2/tweets?ids=…&tweet.fields=public_metrics, up to 100 posts a call. X bills each post returned, so the
   * engine asks only when migration 0069 says a read is due. A post that is gone is simply missing from the answer.
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const out: Record<string, MetricValue[]> = {};
    const ids = [...new Set(platformPostIds.filter((id) => /^\d{1,25}$/.test(id)))];
    if (!ids.length) return out;
    const s = await this.opts.sessions(creds.accountId);
    const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
    for (let i = 0; i < ids.length; i += 100) {
      const q = new URLSearchParams({ ids: ids.slice(i, i + 100).join(','), 'tweet.fields': 'public_metrics' });
      const res = await xApi<{ data?: { id?: unknown; public_metrics?: Record<string, unknown> }[] }>(this.http, s.accessToken, `/2/tweets?${q}`, {}, this.now());
      for (const t of res?.data ?? []) {
        if (typeof t.id !== 'string' || !t.public_metrics) continue;
        const m = t.public_metrics;
        const reposts = n(m.retweet_count);
        const quotes = n(m.quote_count);
        out[t.id] = [
          { metric: 'views', value: n(m.impression_count), sourceField: 'impression_count' },
          { metric: 'likes', value: n(m.like_count), sourceField: 'like_count' },
          { metric: 'comments', value: n(m.reply_count), sourceField: 'reply_count' },
          // Both parts or nothing: one missing part would make the sum too small.
          { metric: 'shares', value: reposts === null || quotes === null ? null : reposts + quotes, sourceField: 'retweet_count+quote_count' },
          { metric: 'saves', value: n(m.bookmark_count), sourceField: 'bookmark_count' },
        ];
      }
    }
    return out;
  }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  /** DELETE /2/tweets/:id (tweet.write). Only ever one post per person's click; a post already gone counts as deleted. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const s = await this.opts.sessions(creds.accountId);
    let out: { data?: { deleted?: unknown } };
    try {
      out = await xApi(this.http, s.accessToken, `/2/tweets/${encodeURIComponent(platformPostId)}`, { method: 'DELETE' }, this.now());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return;
      throw e;
    }
    if (out?.data?.deleted !== true) throw new ApiError(502, 'not_deleted', 'X did not say the post was deleted', 'server');
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return xError(raw.thrown, 'publish');
    const status = raw.status ?? 0;
    return xError(new ApiError(status, status === 402 ? 'payment_required' : String(status), '', kindForStatus(status)), 'prepare');
  }
}

function mediaId(out: MediaOut): string {
  const id = out?.data?.id;
  if (typeof id !== 'string' || !id) throw new ApiError(502, 'no_media_id', 'X did not take a file', 'server');
  return id;
}
