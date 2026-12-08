// Photo posts only. Video upload is a different TikTok endpoint and is not wired here.
// Publishing pulls JPEGs from URLs TikTok can fetch (a verified domain). Until that domain
// exists, the owner downloads the slides or posts by hand. See packages/slideshow/README.md.
import { tiktok as TIKTOK_CAPS } from '../capabilities/tiktok';
import type { Fetch } from '../bluesky/xrpc';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { validateTarget } from '../validate';
import { TikTokAuthError } from './oauth';
import { classifyTikTok, mapPhotoStatus, parseEnvelope, photoInitBody, PHOTO_INIT, STATUS_FETCH, TIKTOK_API, type TikTokPostMode } from './photo';

export interface TikTokSession { openId: string; accessToken: string }
export type TikTokSessionProvider = (accountId: string) => Promise<TikTokSession>;

export interface TikTokConnectorOptions {
  sessions: TikTokSessionProvider;
  fetch?: Fetch;
}

const jsonHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json; charset=UTF-8',
});

export class TikTokConnector implements Connector {
  private readonly http: Fetch;
  // TikTok's API cannot list a creator's posts by caption, so a lost answer cannot be checked here.
  readonly canFindExisting = false;

  constructor(private readonly opts: TikTokConnectorOptions) {
    this.http = opts.fetch ?? fetch;
  }

  capabilities(): PlatformCapabilities { return TIKTOK_CAPS; }

  async connectUrl(): Promise<string> { throw new Error('TikTok sign-in starts from the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('TikTok sign-in ends in the web app.'); }
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  async revoke(): Promise<void> {}
  validate(target: TargetInput): ValidationResult[] { return validateTarget(TIKTOK_CAPS, target); }
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends slideshow photos as they were rendered.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    if (target.media.some((m) => !m.mime.startsWith('image/'))) {
      return { ok: false, error: fail('user_fixable', 'tiktok.no_video', false, 'Own Your Post publishes photo slideshows to TikTok so far, and this post has a video.', 'Post this one by hand, then press Mark as posted.') };
    }
    if (!target.media.length) {
      return { ok: false, error: fail('user_fixable', 'tiktok.no_photos', false, 'A TikTok photo post needs at least one picture.', 'Add the slides, then try again.') };
    }
    if (target.overrides.consentGiven !== true) {
      return { ok: false, error: fail('user_fixable', 'tiktok.consent', false, 'TikTok needs you to approve this exact post before it goes out.', 'Open the slideshow, tick the consent box, and schedule it again.') };
    }
    const mode: TikTokPostMode = target.overrides.tiktokPostMode === 'DIRECT_POST' ? 'DIRECT_POST' : 'MEDIA_UPLOAD';
    const urls = target.media.map((m) => m.url).filter((u) => u.startsWith('https://'));
    if (urls.length !== target.media.length) {
      return { ok: false, error: fail('user_fixable', 'tiktok.no_public_url', false, 'TikTok has to fetch each photo from a public https address, and one of these does not have one.', 'Download the slides and post them yourself, or publish again once the photos have public addresses.') };
    }
    let s: { accessToken: string };
    try {
      s = await this.opts.sessions(creds.accountId);
      if (mode === 'DIRECT_POST') {
        const privacy = typeof target.overrides.privacyLevel === 'string' ? target.overrides.privacyLevel : '';
        const info = await this.creator(s.accessToken);
        if (info && !info.privacyOptions.includes(privacy)) {
          return { ok: false, error: fail('user_fixable', 'tiktok.privacy', false, 'That privacy choice is not available on this TikTok account.', 'Open the slideshow and pick one of the choices TikTok offered.') };
        }
      }
    } catch (thrown) {
      return { ok: false, error: beforeSend(thrown) };
    }
    try {
      const title = typeof target.overrides.title === 'string' ? target.overrides.title : target.caption.split('\n')[0] ?? '';
      const body = photoInitBody({
        mode,
        imageUrls: urls,
        coverIndex: 0,
        title,
        description: target.caption,
        ...(typeof target.overrides.privacyLevel === 'string' ? { privacyLevel: target.overrides.privacyLevel } : {}),
        allowComment: target.overrides.allowComment === true,
        yourBrand: target.overrides.yourBrand === true,
        brandedContent: target.overrides.brandedContent === true,
        labelSynthetic: target.disclosure.is_aigc === true,
      });
      const res = await this.http(`${TIKTOK_API}${PHOTO_INIT}`, { method: 'POST', headers: jsonHeaders(s.accessToken), body: JSON.stringify(body) });
      const raw = await res.json().catch(() => null);
      const parsed = parseEnvelope(res.status, raw ?? {});
      if (parsed.code === 'ok' && parsed.data?.publish_id) {
        return { ok: true, platformPostId: parsed.data.publish_id, state: 'processing' };
      }
      if (res.ok && (raw === null || parsed.code === 'ok' || !parsed.code)) {
        return { ok: false, error: fail('retryable', 'tiktok.unclear_answer', true, 'TikTok answered, but not clearly enough to tell whether it took the post.', 'Look on TikTok before trying again.') };
      }
      return { ok: false, error: classifyTikTok(parsed.http, parsed.code, parsed.message) };
    } catch (thrown) {
      return { ok: false, error: this.classifyError({ thrown }) };
    }
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    let s: { accessToken: string };
    try {
      s = await this.opts.sessions(creds.accountId);
    } catch (thrown) {
      // TikTok already has this publish_id. Failing it here would invite a Retry that sends the post twice,
      // so the engine keeps checking the same id; the account alert asks for reconnecting.
      return { state: 'processing', error: beforeSend(thrown) };
    }
    try {
      const res = await this.http(`${TIKTOK_API}${STATUS_FETCH}`, {
        method: 'POST', headers: jsonHeaders(s.accessToken), body: JSON.stringify({ publish_id: platformPostId }),
      });
      const parsed = parseEnvelope(res.status, await res.json().catch(() => ({})));
      if (parsed.code !== 'ok') {
        // The question failed, not the post. TikTok has this publish_id, so failing it here would invite a
        // Retry that sends it twice; keep checking, and let an account error raise the reconnect alert.
        return { state: 'processing', error: classifyTikTok(parsed.http, parsed.code, parsed.message) };
      }
      const mapped = mapPhotoStatus(parsed.data?.status, parsed.data?.fail_reason);
      if (mapped.state === 'failed') {
        return { state: 'failed', error: classifyTikTok(200, mapped.reason || 'failed', mapped.reason) };
      }
      if (mapped.state === 'processing') return { state: 'processing' };
      if (mapped.state === 'inbox') {
        return { state: 'processing', error: fail('policy_hold', 'tiktok.in_inbox', false, 'The slideshow is in your TikTok inbox and is not posted yet.', 'Open TikTok, finish the post from your inbox, and Own Your Post will see it go up.') };
      }
      const publicId = parsed.data?.publicaly_available_post_id?.[0];
      return { state: 'published', ...(publicId ? { permalink: `https://www.tiktok.com/photo/${publicId}` } : {}) };
    } catch (thrown) {
      return { state: 'processing', error: this.classifyError({ thrown }) };
    }
  }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    return null;
  }

  async readBack(_creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(_creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  async fetchPostMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async deletePost(): Promise<void> { throw new Error('Deleting a TikTok post is done in the TikTok app, after a person confirms it.'); }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.body && typeof raw.body === 'object') {
      const parsed = parseEnvelope(raw.status ?? 0, raw.body);
      if (parsed.code && parsed.code !== 'ok') return classifyTikTok(parsed.http, parsed.code, parsed.message);
    }
    const aborted = raw.thrown instanceof Error && (raw.thrown.name === 'AbortError' || raw.thrown.name === 'TimeoutError');
    return {
      class: 'retryable', code: 'tiktok.unreachable', mayHavePublished: true,
      ownerMessage: aborted ? 'TikTok did not answer in time, and the post may have gone through.' : 'Own Your Post could not reach TikTok, and the post may have gone through.',
      ownerAction: 'Own Your Post will look for it before trying again.',
    };
  }

  private async creator(token: string): Promise<{ privacyOptions: string[] } | null> {
    const res = await this.http(`${TIKTOK_API}/v2/post/publish/creator_info/query/`, { method: 'POST', headers: jsonHeaders(token) });
    const body = await res.json().catch(() => ({})) as { data?: { privacy_level_options?: string[] }; error?: { code?: string } };
    if (!res.ok || (body.error?.code && body.error.code !== 'ok')) return null;
    return { privacyOptions: body.data?.privacy_level_options ?? [] };
  }
}

// A sign-in or network problem before the publish request was sent: nothing can have been posted.
function beforeSend(thrown: unknown): PlatformError {
  // Token renewal throws the same error type for a busy or broken TikTok (429, 5xx) as for a dead sign-in;
  // only the second means reconnecting.
  const busy = thrown instanceof TikTokAuthError && /^(http_(429|5\d\d)|temporarily_unavailable|server_error|rate_limit_exceeded)$/.test(thrown.code);
  if (thrown instanceof TikTokAuthError && !busy) return { ...classifyTikTok(401, 'access_token_invalid'), ownerMessage: thrown.message || 'TikTok disconnected this account.' };
  return fail('retryable', 'tiktok.unreachable_before_send', false, 'Own Your Post could not reach TikTok, and nothing was sent.', 'Own Your Post will try again.');
}

function fail(kind: PlatformError['class'], code: string, mayHavePublished: boolean, ownerMessage: string, ownerAction: string): PlatformError {
  return { class: kind, code, mayHavePublished, ownerMessage, ownerAction };
}
