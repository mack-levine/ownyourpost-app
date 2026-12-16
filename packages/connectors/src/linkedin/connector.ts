// LinkedIn connector: a member's own profile posts words, one photo, or one video. Platform notes:
// docs/platforms/linkedin.md (re-read 2026-12-16).
// This follows LinkedIn's self-serve "Share on LinkedIn" guide (w_member_social): a file is registered
// (POST /v2/assets?action=registerUpload), its bytes are sent to the upload address LinkedIn hands back, and the
// post is POST /v2/ugcPosts. The newer versioned Posts API (/rest/posts) is documented for Marketing partners;
// whether a self-serve app may call it is not stated, so it is not used here.
// The text is plain, as written. LinkedIn takes no idempotency key and a member's own posts cannot be read
// back (r_member_social is closed), so a lost answer is handed to a person (canFindExisting).
import { linkedin as LI_CAPS } from '../capabilities/linkedin';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import {
  API_TIMEOUT_MS, ApiError, kindForStatus, platformError, readBody, readMedia, refusal, retryAfterHeader, type ApiPhase, type Who,
} from '../webapi';
import { LINKEDIN_API } from './oauth';

const WHO: Who = { prefix: 'linkedin', label: 'LinkedIn' };
/** LinkedIn's limit for a post's text: "The maximum length of the text of a UGC Post is 3,000 characters." */
export const LINKEDIN_TEXT_MAX = 3000;
const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/gif'];

export interface LinkedInSession { personId: string; accessToken: string }
export type LinkedInSessionProvider = (accountId: string) => Promise<LinkedInSession>;

export interface LinkedInConnectorOptions {
  sessions: LinkedInSessionProvider;
  fetch?: Fetch;
  /** Reads Own Your Post's own photos and videos. Defaults to `fetch`. */
  mediaFetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long LinkedIn may take to make an uploaded file ready before the run gives up and tries later. */
  mediaWaitMs?: number;
}

interface LiCall { method?: 'GET' | 'POST' | 'DELETE'; json?: unknown }

/** One call to LinkedIn's API. A refusal becomes an ApiError. Returns the body and the headers (the post id is in a header). */
async function liApi<T>(http: Fetch, token: string, path: string, call: LiCall, now: number): Promise<{ body: T; headers: Headers; status: number }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, 'x-restli-protocol-version': '2.0.0', accept: 'application/json' };
  if (call.json !== undefined) headers['content-type'] = 'application/json';
  const res = await http(`${LINKEDIN_API}${path}`, {
    method: call.method ?? (call.json !== undefined ? 'POST' : 'GET'),
    headers,
    ...(call.json !== undefined ? { body: JSON.stringify(call.json) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const body = await readBody(res);
  if (!res.ok) {
    const b = (body ?? {}) as { message?: unknown; serviceErrorCode?: unknown; code?: unknown };
    const message = typeof b.message === 'string' ? b.message : '';
    const code = typeof b.code === 'string' ? b.code : typeof b.serviceErrorCode === 'number' ? String(b.serviceErrorCode) : `HTTP ${res.status}`;
    throw new ApiError(res.status, code, message, liKind(res.status, message), res.status === 429 ? retryAfterHeader(res.headers, now) : undefined);
  }
  return { body: body as T, headers: res.headers, status: res.status };
}

/** LinkedIn's refusals by kind. A 422 is the post itself (a repeat of a recent post, or text it will not take). */
function liKind(status: number, message: string) {
  if (status === 401) return 'auth' as const;
  if (status === 422) return 'invalid' as const;
  if (status === 403 && /revoked|expired/i.test(message)) return 'auth' as const;
  return kindForStatus(status);
}

/** LinkedIn's refusals, in the owner's words. */
export function linkedinError(e: unknown, phase: ApiPhase): PlatformError {
  if (e instanceof ApiError && e.status === 403 && e.kind === 'permission') {
    const said = e.message && e.message !== e.code ? ` LinkedIn said: ${e.message}` : '';
    return {
      class: 'user_fixable', code: 'linkedin.forbidden', platformCode: e.code || '403', mayHavePublished: false, affectsAccount: true,
      ownerMessage: `LinkedIn refused to let Own Your Post post for this profile (403).${said}`,
      ownerAction: 'Connect LinkedIn again and allow posting when LinkedIn asks, then press Retry.',
    };
  }
  return platformError(e, phase, WHO);
}

export class LinkedInConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly canFindExisting = false;

  constructor(private readonly opts: LinkedInConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  capabilities(): PlatformCapabilities { return LI_CAPS; }

  // Sign-in needs the app's sealing key and the site's return address, so it lives in the web app.
  async connectUrl(): Promise<string> { throw new Error('LinkedIn sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('LinkedIn sign-in ends in the web app.'); }
  async refresh(): Promise<{ expiresAt?: string }> { return {}; } // no refresh tokens for self-serve apps: the owner connects again
  /** The owner removes Own Your Post on LinkedIn (Settings, Data privacy, Permitted services). */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] {
    return validateTarget(LI_CAPS, target);
  }
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to LinkedIn as they are.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput, _idempotencyKey?: string): Promise<PublishResult> {
    const media = target.media;
    if (media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_item', `Own Your Post posts one photo or one video to LinkedIn, and this post has ${media.length}.`, 'Keep one, then press Retry.') };
    }
    const item = media[0];
    const kind = item ? mediaKind(item.mime) : null;
    if (item && kind !== 'video' && !PHOTO_MIMES.includes(item.mime)) {
      return { ok: false, error: refusal(WHO, 'photo_type', 'LinkedIn takes JPEG, PNG or GIF photos.', 'Use a JPEG or PNG, then press Retry.') };
    }
    if (item && kind === 'video' && item.mime !== 'video/mp4') {
      return { ok: false, error: refusal(WHO, 'video_type', 'LinkedIn takes MP4 videos.', 'Use an MP4 video, then press Retry.') };
    }
    const text = lfOnly(target.caption).trim();
    if (!text && !item) {
      return { ok: false, error: refusal(WHO, 'empty', 'This LinkedIn post has no words and no photo or video.', 'Add something to post, then press Retry.') };
    }
    if (text.length > LINKEDIN_TEXT_MAX) {
      return { ok: false, error: refusal(WHO, 'too_long', `LinkedIn takes up to ${LINKEDIN_TEXT_MAX.toLocaleString('en-US')} characters, and this post has ${text.length.toLocaleString('en-US')}.`, 'Shorten it, then press Retry.') };
    }

    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const author = `urn:li:person:${s.personId}`;
      const asset = item ? await this.upload(s, author, item, kind === 'video') : null;

      const share: Record<string, unknown> = {
        shareCommentary: { text },
        shareMediaCategory: asset ? (kind === 'video' ? 'VIDEO' : 'IMAGE') : 'NONE',
      };
      if (asset) share.media = [{ status: 'READY', media: asset }];
      const body = {
        author,
        lifecycleState: 'PUBLISHED',
        specificContent: { 'com.linkedin.ugc.ShareContent': share },
        visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
      };
      phase = 'publish';
      const out = await liApi<{ id?: unknown }>(this.http, s.accessToken, '/v2/ugcPosts', { json: body }, this.now());
      // "the newly created post will be identified by the X-RestLi-Id response header"
      const id = out.headers.get('x-restli-id') ?? (typeof out.body?.id === 'string' ? out.body.id : '');
      if (!/^urn:li:(share|ugcPost):[0-9]+$/.test(id)) throw new Error('LinkedIn answered without a post id');
      return { ok: true, platformPostId: id, permalink: `https://www.linkedin.com/feed/update/${id}/`, state: 'published' };
    } catch (e) {
      return { ok: false, error: linkedinError(e, phase) };
    }
  }

  /** Registers one file, sends its bytes, and waits until LinkedIn has it ready. Nothing is posted by this step. */
  private async upload(s: LinkedInSession, owner: string, m: Rendition, video: boolean): Promise<string> {
    const reg = await liApi<{ value?: { asset?: unknown; uploadMechanism?: Record<string, { uploadUrl?: unknown } | undefined> } }>(
      this.http, s.accessToken, '/v2/assets?action=registerUpload', {
        json: {
          registerUploadRequest: {
            recipes: [video ? 'urn:li:digitalmediaRecipe:feedshare-video' : 'urn:li:digitalmediaRecipe:feedshare-image'],
            owner,
            serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
          },
        },
      }, this.now());
    const asset = reg.body?.value?.asset;
    const uploadUrl = reg.body?.value?.uploadMechanism?.['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest']?.uploadUrl;
    if (typeof asset !== 'string' || !/^urn:li:digitalmediaAsset:[A-Za-z0-9_-]+$/.test(asset) || typeof uploadUrl !== 'string') {
      throw new ApiError(502, 'no_upload_url', 'LinkedIn did not give an address to send the file to', 'server');
    }
    const u = new URL(uploadUrl);
    // The upload address must be LinkedIn's own, since the member's token goes with it.
    if (u.protocol !== 'https:' || !(u.hostname === 'api.linkedin.com' || u.hostname.endsWith('.linkedin.com'))) {
      throw new ApiError(502, 'odd_upload_url', 'LinkedIn gave an upload address that is not its own', 'server');
    }
    const blob = await readMedia(this.media, m);
    // The guide's example sends the file with curl --upload-file, which is a PUT.
    const res = await this.http(uploadUrl, {
      method: 'PUT',
      headers: { authorization: `Bearer ${s.accessToken}`, 'content-type': m.mime },
      body: blob,
      redirect: 'error',
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) {
      const b = (await readBody(res) ?? {}) as { message?: unknown };
      throw new ApiError(res.status, `upload_${res.status}`, typeof b.message === 'string' ? b.message : '', liKind(res.status, ''));
    }
    await this.waitReady(s, asset);
    return asset;
  }

  /** Waits for the file's status to be AVAILABLE (GET /v2/assets/{id}). */
  private async waitReady(s: LinkedInSession, asset: string): Promise<void> {
    const id = asset.slice('urn:li:digitalmediaAsset:'.length);
    const deadline = this.now() + (this.opts.mediaWaitMs ?? 120_000);
    for (;;) {
      const out = await liApi<{ recipes?: { status?: unknown }[]; status?: unknown }>(this.http, s.accessToken, `/v2/assets/${encodeURIComponent(id)}`, {}, this.now());
      const states = (out.body?.recipes ?? []).map((r) => r?.status);
      if (states.includes('AVAILABLE')) return;
      if (states.some((st) => st === 'PROCESSING_FAILED' || st === 'CLIENT_ERROR')) {
        throw new ApiError(400, 'media_failed', 'LinkedIn could not process the file', 'invalid');
      }
      if (this.now() >= deadline) throw new ApiError(503, 'media_not_ready', 'the file was still being prepared', 'server');
      await this.sleep(3_000);
    }
  }

  // A member's own posts cannot be read back without r_member_social, which LinkedIn no longer grants.
  async getStatus(): Promise<StatusResult> { return { state: 'not_found' }; }
  async readBack(): Promise<{ permalink?: string } | null> { return null; }
  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('LinkedIn is not searched for a post that may already be up');
  }
  async fetchPostMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /** DELETE /v2/ugcPosts/{urn}, URL-encoded. "UGC Post deletions are idempotent", and a post already gone counts as deleted. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    if (!/^urn:li:(share|ugcPost):[0-9]+$/.test(platformPostId)) throw new Error('not a LinkedIn post id');
    const s = await this.opts.sessions(creds.accountId);
    try {
      await liApi(this.http, s.accessToken, `/v2/ugcPosts/${encodeURIComponent(platformPostId)}`, { method: 'DELETE' }, this.now());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return;
      throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return linkedinError(raw.thrown, 'publish');
    const status = raw.status ?? 0;
    return linkedinError(new ApiError(status, String(status), '', liKind(status, '')), 'prepare');
  }
}
