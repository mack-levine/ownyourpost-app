// Slack connector: words, up to 10 photos, or one video, posted to one channel by the owner's own Slack app.
// Platform notes: docs/platforms/slack.md (2026-12-02). Words go with chat.postMessage. Files are uploaded
// (files.getUploadURLExternal, then the bytes) and shared in one message by files.completeUploadExternal,
// which is the step that posts. Slack has no idempotency key, so a lost answer is handed to a person
// (canFindExisting). A post with files has no message id in Slack's answer, so it is recorded by its first
// file's id and is not read back.
import { slack as SLACK_CAPS } from '../capabilities/slack';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import { altTexts } from '../meta/shared';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { ApiError, fileName, kindForStatus, platformError, readMedia, refusal, type ApiPhase, type Who } from '../webapi';
import { slackApi, slackUpload } from './api';

const WHO: Who = { prefix: 'slack', label: 'Slack' };
const FILES_MAX = SLACK_CAPS.postTypes.find((t) => t.type === 'feed_image')!.media.max;

/** What Own Your Post keeps for a connected channel (sealed at rest by the app). */
export interface SlackTokens { botToken: string; channelId: string; teamId: string; obtainedAt: number }

export interface SlackSession { botToken: string; channelId: string }
export type SlackSessionProvider = (accountId: string) => Promise<SlackSession>;
export interface SlackConnectorOptions { sessions: SlackSessionProvider; fetch?: Fetch; mediaFetch?: Fetch; now?: () => number }

export class SlackConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  readonly canFindExisting = false;

  constructor(private readonly opts: SlackConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
  }

  capabilities(): PlatformCapabilities { return SLACK_CAPS; }

  async connectUrl(): Promise<string> { throw new Error('A Slack channel is connected by pasting its app token on the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Slack is connected without a sign-in screen.'); }
  /** A bot token does not run out unless token rotation is switched on, which the setup steps leave off. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  /** The owner removes the app from their workspace in Slack. */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] { return validateTarget(SLACK_CAPS, target); }
  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Slack as they are.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_video', 'Own Your Post publishes one video on its own to Slack, and this post has more with it.', 'Keep one video, or only photos, then press Retry.') };
    }
    if (media.length > FILES_MAX) {
      return { ok: false, error: refusal(WHO, 'too_many_photos', `Own Your Post publishes up to ${FILES_MAX} files to Slack at once, and this post has ${media.length}.`, `Remove ${media.length - FILES_MAX}, then press Retry.`) };
    }
    const text = lfOnly(target.caption).trim();
    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      if (!media.length) {
        phase = 'publish';
        const out = await slackApi<{ ts?: unknown; channel?: unknown }>(this.http, s.botToken, 'chat.postMessage', { channel: s.channelId, text }, this.now());
        if (typeof out.ts !== 'string' || !out.ts) throw new Error('Slack answered without a message');
        const channel = typeof out.channel === 'string' ? out.channel : s.channelId;
        const permalink = await this.permalink(s, channel, out.ts).catch(() => undefined);
        return { ok: true, platformPostId: `${channel}:${out.ts}`, ...(permalink ? { permalink } : {}), state: 'published' };
      }

      const alts = altTexts(target.overrides.altText, media.length);
      const files: { id: string; title: string }[] = [];
      for (const [i, m] of media.entries()) {
        const data = await readMedia(this.media, m);
        const name = fileName(m, i);
        const up = await slackApi<{ upload_url?: unknown; file_id?: unknown }>(this.http, s.botToken, 'files.getUploadURLExternal',
          { filename: name, length: String(data.size), alt_txt: alts[i]?.slice(0, 1000) }, this.now());
        if (typeof up.upload_url !== 'string' || typeof up.file_id !== 'string') throw new ApiError(502, 'no_upload_url', 'Slack did not give an upload address', 'server');
        await slackUpload(this.http, up.upload_url, data);
        files.push({ id: up.file_id, title: name });
      }
      phase = 'publish';
      const done = await slackApi<{ files?: { id?: unknown }[] }>(this.http, s.botToken, 'files.completeUploadExternal',
        { files: JSON.stringify(files), channel_id: s.channelId, initial_comment: text || undefined }, this.now());
      const first = Array.isArray(done.files) ? done.files[0]?.id : undefined;
      return { ok: true, platformPostId: `file:${typeof first === 'string' ? first : files[0]!.id}`, state: 'published' };
    } catch (e) {
      return { ok: false, error: platformError(e, phase, WHO) };
    }
  }

  private async permalink(s: SlackSession, channel: string, ts: string): Promise<string | undefined> {
    const out = await slackApi<{ permalink?: unknown }>(this.http, s.botToken, 'chat.getPermalink', { channel, message_ts: ts }, this.now());
    return typeof out.permalink === 'string' && out.permalink.startsWith('https://') ? out.permalink : undefined;
  }

  /** Once Slack accepts a message it is up. A words-only post's link is looked up again. */
  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    const m = /^([CG][A-Z0-9]+):(\d+\.\d+)$/.exec(platformPostId);
    if (!m) return { state: 'published' };
    try {
      const s = await this.opts.sessions(creds.accountId);
      const permalink = await this.permalink(s, m[1]!, m[2]!);
      return { state: 'published', ...(permalink ? { permalink } : {}) };
    } catch (e) {
      if (e instanceof ApiError && e.code === 'message_not_found') return { state: 'not_found' };
      return { state: 'published' };
    }
  }

  async readBack(): Promise<{ permalink?: string } | null> { return null; }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('Slack is not searched for a post that may already be up');
  }

  async fetchPostMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /**
   * chat.delete (chat:write) on a words-only post, which is recorded as channel:ts. With a bot token Slack deletes
   * only the bot's own messages. A post with files has no message ts here, so it is left to the owner in Slack.
   * A message already gone counts as deleted.
   */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const m = /^([CG][A-Z0-9]+):(\d+\.\d+)$/.exec(platformPostId);
    if (!m) throw new Error('Delete this message in Slack.');
    const s = await this.opts.sessions(creds.accountId);
    try {
      await slackApi(this.http, s.botToken, 'chat.delete', { channel: m[1]!, ts: m[2]! }, this.now());
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'message_not_found')) throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return platformError(raw.thrown, 'publish', WHO);
    const b = (raw.body ?? {}) as { error?: unknown };
    const status = raw.status ?? 0;
    const error = typeof b.error === 'string' ? b.error : String(status);
    return platformError(new ApiError(status, error, error, kindForStatus(status)), 'prepare', WHO);
  }
}
