// YouTube video uploads through the YouTube Data API (videos.insert, resumable upload). Rules:
// docs/platforms/youtube.md (re-read 2026-12-14). One video per post; the title is the caption's first line, cut
// to 100 characters, and the description is the caption. Who can see it and whether it is made for kids are the
// approving person's choices; nothing is assumed. The altered-or-synthetic label is sent only when the owner
// turned it on.
import { youtube as YOUTUBE_CAPS } from '../capabilities/youtube';
import type { Fetch } from '../bluesky/xrpc';
import { captionHash, lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, FindExistingQuery, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { validateTarget } from '../validate';
import { YOUTUBE_API, YouTubeAuthError } from './oauth';

export const YOUTUBE_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
export const PRIVACY = ['public', 'unlisted', 'private'] as const;

export interface YouTubeSession { accessToken: string }
export type YouTubeSessionProvider = (accountId: string) => Promise<YouTubeSession>;

export interface YouTubeConnectorOptions {
  sessions: YouTubeSessionProvider;
  /** For YouTube's own addresses. */
  fetch?: Fetch;
  /** For reading the video from Own Your Post's storage. */
  mediaFetch?: Fetch;
}

/** The title: the caption's first line with words, cut to 100 characters (code points, so no half emoji). */
export function youtubeTitle(caption: string): string {
  const line = lfOnly(caption).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return Array.from(line).slice(0, 100).join('').trim();
}

export const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;

export class YouTubeConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;

  constructor(private readonly opts: YouTubeConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? fetch;
  }

  capabilities(): PlatformCapabilities { return YOUTUBE_CAPS; }

  async connectUrl(): Promise<string> { throw new Error('YouTube sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('YouTube sign-in ends in the web app.'); }
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  async revoke(): Promise<void> {}
  validate(target: TargetInput): ValidationResult[] { return validateTarget(YOUTUBE_CAPS, target); }
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends the video as it was uploaded.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const o = target.overrides;
    const video = target.media[0];
    if (target.media.length !== 1 || !video || !video.mime.startsWith('video/')) {
      return no('youtube.one_video', 'A YouTube post is one video on its own.', 'Edit the post so it has one video and nothing else.');
    }
    // YouTube's policy: the person approves each upload. The approval in Own Your Post records it.
    if (o.consentGiven !== true) {
      return no('youtube.consent', 'YouTube needs a person to approve this exact upload before it goes out.', 'Open the post, make the YouTube choices and approve it.');
    }
    const privacy = typeof o.privacyStatus === 'string' && (PRIVACY as readonly string[]).includes(o.privacyStatus) ? o.privacyStatus : null;
    if (!privacy || typeof o.madeForKids !== 'boolean') {
      return no('youtube.choices', 'This YouTube post has no choice yet for who can see it, or whether it is made for kids.', 'Open the post, make both choices and approve it.');
    }
    const description = lfOnly(target.caption).trim();
    const title = typeof o.title === 'string' && o.title.trim() ? Array.from(o.title.trim()).slice(0, 100).join('') : youtubeTitle(description);
    if (!title) return no('youtube.no_title', 'YouTube needs a title, and the words are empty.', 'Write the words; the first line becomes the title.');
    if (/[<>]/.test(title) || /[<>]/.test(description)) {
      return no('youtube.angle_brackets', 'YouTube does not allow the characters < and > in a title or description.', 'Take them out of the words, then approve the post again.');
    }
    if (!video.url.startsWith('https://')) {
      return no('youtube.no_media_url', 'Own Your Post could not read the video from its storage.', 'Add the video again, then approve the post again.');
    }

    let token: string;
    try {
      token = (await this.opts.sessions(creds.accountId)).accessToken;
    } catch (thrown) {
      return { ok: false, error: beforeSend(thrown) };
    }

    // 1. Open an upload session with the video's details. Nothing exists on YouTube yet.
    let session: string;
    try {
      const res = await this.http(`${YOUTUBE_UPLOAD}?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json; charset=UTF-8',
          'x-upload-content-length': String(video.bytes),
          'x-upload-content-type': video.mime,
        },
        body: JSON.stringify({
          snippet: { title, description },
          status: { privacyStatus: privacy, selfDeclaredMadeForKids: o.madeForKids, containsSyntheticMedia: target.disclosure.containsSyntheticMedia === true },
        }),
      });
      const location = res.headers.get('location');
      if (!res.ok || !location?.startsWith('https://')) {
        return { ok: false, error: { ...classifyYouTube(res.status, await res.json().catch(() => null)), mayHavePublished: false } };
      }
      session = location;
    } catch {
      return { ok: false, error: fail('retryable', 'youtube.unreachable_before_send', false, 'Own Your Post could not reach YouTube, and nothing was sent.', 'Own Your Post will try again.') };
    }

    // 2. Send the video, read straight from storage.
    let file: Response;
    try {
      file = await this.media(video.url);
      if (!file.ok || !file.body) throw new Error(`storage ${file.status}`);
    } catch {
      return { ok: false, error: fail('retryable', 'youtube.media_unreadable', false, 'Own Your Post could not read the video from its storage, and nothing was sent.', 'Own Your Post will try again.') };
    }
    try {
      const res = await this.http(session, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-length': String(video.bytes), 'content-type': video.mime },
        body: file.body,
        duplex: 'half',
      } as RequestInit);
      const body = await res.json().catch(() => null);
      if (res.status === 200 || res.status === 201) return uploaded(body);
      // 500, 502, 503 and 504 may hide a finished upload: ask the session (resumable upload guide).
      if ([500, 502, 503, 504].includes(res.status)) return this.askSession(session, video.bytes, token);
      return { ok: false, error: { ...classifyYouTube(res.status, body), mayHavePublished: false } };
    } catch {
      return this.askSession(session, video.bytes, token);
    }
  }

  // After a lost answer: an empty PUT with "bytes */SIZE" returns the finished video, or 308 when it is not finished.
  private async askSession(session: string, size: number, token: string): Promise<PublishResult> {
    try {
      const res = await this.http(session, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-length': '0', 'content-range': `bytes */${size}` } });
      if (res.status === 200 || res.status === 201) return uploaded(await res.json().catch(() => null));
      if (res.status === 308 || res.status === 404) {
        // Not finished, or the session ran out: YouTube made no video.
        return { ok: false, error: fail('retryable', 'youtube.upload_incomplete', false, 'The video did not finish uploading to YouTube, so nothing was posted.', 'Own Your Post will try again.') };
      }
    } catch { /* fall through */ }
    return { ok: false, error: fail('retryable', 'youtube.unclear_answer', true, 'The video was sent, but YouTube did not say whether it took it.', 'Own Your Post will look on the channel before trying again.') };
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    let token: string;
    try {
      token = (await this.opts.sessions(creds.accountId)).accessToken;
    } catch (thrown) {
      // The video exists. Keep checking the same id; the account alert asks for reconnecting.
      return { state: 'processing', error: beforeSend(thrown) };
    }
    try {
      const res = await this.http(`${YOUTUBE_API}/videos?part=status,processingDetails&id=${encodeURIComponent(platformPostId)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await res.json().catch(() => null) as { items?: VideoResource[] } | null;
      if (!res.ok) return { state: 'processing', error: classifyYouTube(res.status, body) };
      const v = body?.items?.[0];
      if (!v) return { state: 'not_found' };
      return statusOf(v);
    } catch (thrown) {
      return { state: 'processing', error: this.classifyError({ thrown }) };
    }
  }

  // The channel's newest uploads (its uploads playlist, 1 unit a page), matched by their description.
  async findExisting(creds: AccountCredentials, q: FindExistingQuery): Promise<{ platformPostId: string; permalink?: string } | null> {
    const { accessToken } = await this.opts.sessions(creds.accountId);
    const get = async <T>(path: string): Promise<T> => {
      const res = await this.http(`${YOUTUBE_API}${path}`, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw new Error(`YouTube answered ${res.status} while looking for the video`);
      return await res.json() as T;
    };
    const ch = await get<{ items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }>('/channels?part=contentDetails&mine=true');
    const uploads = ch.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) return null;
    const from = Date.parse(q.windowStart);
    const to = Date.parse(q.windowEnd);
    // Newest first: read pages until they are older than the window, so a lost upload is never sent twice.
    let page = '';
    for (let n = 0; n < 20; n++) {
      const list = await get<{ nextPageToken?: string; items?: { snippet?: { description?: string; publishedAt?: string; resourceId?: { videoId?: string } } }[] }>(
        `/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(uploads)}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      let older = false;
      for (const item of list.items ?? []) {
        const s = item.snippet;
        const at = Date.parse(s?.publishedAt ?? '');
        if (at < from) { older = true; continue; }
        if (s?.resourceId?.videoId && typeof s.description === 'string' && captionHash(s.description) === q.captionHash && !(at > to)) {
          return { platformPostId: s.resourceId.videoId, permalink: watchUrl(s.resourceId.videoId) };
        }
      }
      if (older || !list.nextPageToken) return null;
      page = list.nextPageToken;
    }
    // 1,000 uploads inside the window and still no match: refuse to say "not there".
    throw new Error('Too many YouTube uploads to look through; check the channel by hand before trying again.');
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { permalink: watchUrl(platformPostId) } : null;
  }

  /**
   * videos.list part=statistics (youtube.readonly, 1 unit for up to 50 videos): viewCount, likeCount and
   * commentCount, which YouTube sends as strings (docs/platforms/youtube.md). A video that is gone is left out.
   */
  async fetchPostMetrics(creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const { accessToken } = await this.opts.sessions(creds.accountId);
    const n = (v: unknown) => (typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : null);
    const out: Record<string, MetricValue[]> = {};
    for (let i = 0; i < platformPostIds.length; i += 50) {
      const ids = platformPostIds.slice(i, i + 50).map(encodeURIComponent).join(',');
      const res = await this.http(`${YOUTUBE_API}/videos?part=statistics&id=${ids}`, { headers: { authorization: `Bearer ${accessToken}` } });
      const body = await res.json().catch(() => null) as { items?: { id?: string; statistics?: Record<string, unknown> }[] } | null;
      if (!res.ok) throw Object.assign(new Error(`YouTube answered ${res.status} while reading numbers`), { status: res.status, body });
      for (const v of body?.items ?? []) {
        if (!v.id) continue;
        out[v.id] = [
          { metric: 'views', value: n(v.statistics?.viewCount), sourceField: 'viewCount' },
          { metric: 'likes', value: n(v.statistics?.likeCount), sourceField: 'likeCount' },
          { metric: 'comments', value: n(v.statistics?.commentCount), sourceField: 'commentCount' },
        ];
      }
    }
    return out;
  }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async deletePost(): Promise<void> { throw new Error('Deleting a YouTube video is done in YouTube Studio, after a person confirms it.'); }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.status) return classifyYouTube(raw.status, raw.body);
    // A numbers read that YouTube refused carries its answer.
    const t = raw.thrown as { status?: unknown; body?: unknown } | undefined;
    if (t && typeof t.status === 'number') return classifyYouTube(t.status, t.body);
    // A sign-in Google refused on refresh means reconnect, not wait.
    if (raw.thrown instanceof YouTubeAuthError) return beforeSend(raw.thrown);
    return fail('retryable', 'youtube.unreachable', true, 'Own Your Post could not reach YouTube, and the video may have gone up.', 'Own Your Post will look on the channel before trying again.');
  }
}

export interface VideoResource {
  id?: string;
  status?: { uploadStatus?: string; failureReason?: string; rejectionReason?: string };
  processingDetails?: { processingStatus?: string };
}

function uploaded(body: unknown): PublishResult {
  const v = body as VideoResource | null;
  if (!v?.id) {
    return { ok: false, error: fail('retryable', 'youtube.unclear_answer', true, 'YouTube answered, but not clearly enough to tell whether it took the video.', 'Own Your Post will look on the channel before trying again.') };
  }
  const st = statusOf(v);
  if (st.state === 'failed') return { ok: false, error: st.error! };
  return { ok: true, platformPostId: v.id, permalink: watchUrl(v.id), state: st.state === 'published' ? 'published' : 'processing' };
}

export function statusOf(v: VideoResource): StatusResult {
  const up = v.status?.uploadStatus;
  if (up === 'failed') return { state: 'failed', error: fail('permanent', `youtube.failed_${v.status?.failureReason ?? 'unknown'}`, false, `YouTube could not process the video (${v.status?.failureReason ?? 'no reason given'}).`, 'Check the video plays, upload it again and approve a new post.') };
  if (up === 'rejected') return { state: 'failed', error: fail('permanent', `youtube.rejected_${v.status?.rejectionReason ?? 'unknown'}`, false, `YouTube rejected the video (${v.status?.rejectionReason ?? 'no reason given'}).`, 'Look in YouTube Studio for the reason.') };
  if (up === 'deleted') return { state: 'failed', error: fail('permanent', 'youtube.deleted', false, 'The video was deleted on YouTube.', 'Nothing to do unless you want to post it again.') };
  const p = v.processingDetails?.processingStatus;
  if (p === 'failed' || p === 'terminated') return { state: 'failed', error: fail('permanent', `youtube.processing_${p}`, false, 'YouTube could not finish processing the video.', 'Upload it again and approve a new post.') };
  if (up === 'processed' || p === 'succeeded') return { state: 'published', ...(v.id ? { permalink: watchUrl(v.id) } : {}) };
  return { state: 'processing' };
}

/** Google's error body: { error: { code, message, errors: [{ reason }] } }. */
export function classifyYouTube(status: number, body: unknown): PlatformError {
  const err = (body as { error?: { message?: string; errors?: { reason?: string }[] } } | null)?.error;
  const reason = err?.errors?.[0]?.reason ?? '';
  const base = { platformCode: reason || String(status), mayHavePublished: false };
  if (status === 401 || reason === 'authError') {
    return { ...base, class: 'user_fixable', code: 'youtube.token_expired', affectsAccount: true, ownerMessage: 'YouTube signed Own Your Post out of this channel.', ownerAction: 'Connect it again on the Accounts page, then press Retry.' };
  }
  if (reason === 'youtubeSignupRequired') {
    return { ...base, class: 'user_fixable', code: 'youtube.no_channel', affectsAccount: true, ownerMessage: 'This Google account has no YouTube channel.', ownerAction: 'Make the channel on YouTube, connect again, then press Retry.' };
  }
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    return { ...base, class: 'retryable', code: 'youtube.quota_exceeded', retryAfterMs: 3_600_000, ownerMessage: 'Own Your Post has used its YouTube uploads for today.', ownerAction: 'It tries again later; YouTube resets the count at midnight Pacific time.' };
  }
  if (reason === 'uploadLimitExceeded') {
    return { ...base, class: 'retryable', code: 'youtube.channel.quota_exceeded', retryAfterMs: 3 * 3_600_000, ownerMessage: 'This channel has reached YouTube\'s upload limit for now.', ownerAction: 'Own Your Post tries again in a few hours.' };
  }
  if (status === 403 || reason === 'forbidden' || reason === 'insufficientPermissions') {
    return { ...base, class: 'user_fixable', code: 'youtube.forbidden', affectsAccount: true, ownerMessage: 'YouTube did not let Own Your Post upload to this channel.', ownerAction: 'Connect it again, allow uploading videos, then press Retry.' };
  }
  if (status === 429 || status >= 500) {
    return { ...base, class: 'retryable', code: 'youtube.busy', ownerMessage: 'YouTube was busy, and nothing was posted.', ownerAction: 'Own Your Post will try again.' };
  }
  return { ...base, class: 'user_fixable', code: `youtube.${reason || `http_${status}`}`, ownerMessage: `YouTube refused the video: ${(err?.message ?? 'no reason given').slice(0, 200)}`, ownerAction: 'Fix the post, then approve it again.' };
}

// A sign-in or network problem before anything was sent.
function beforeSend(thrown: unknown): PlatformError {
  const dead = thrown instanceof YouTubeAuthError && /^(invalid_grant|invalid_client|unauthorized_client|not_set_up|expired)$/.test(thrown.code);
  if (dead) return { ...classifyYouTube(401, null), ownerMessage: thrown.message || 'YouTube signed Own Your Post out of this channel.' };
  return fail('retryable', 'youtube.unreachable_before_send', false, 'Own Your Post could not reach YouTube, and nothing was sent.', 'Own Your Post will try again.');
}

function no(code: string, ownerMessage: string, ownerAction: string): PublishResult {
  return { ok: false, error: fail('user_fixable', code, false, ownerMessage, ownerAction) };
}

function fail(kind: PlatformError['class'], code: string, mayHavePublished: boolean, ownerMessage: string, ownerAction: string): PlatformError {
  return { class: kind, code, mayHavePublished, ownerMessage, ownerAction };
}
