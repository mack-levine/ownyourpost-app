// Discord connector: words, up to 10 photos, or one video, posted to one channel through its incoming
// webhook. Platform notes: docs/platforms/discord.md (2026-12-02). The message is made in one call that
// waits for Discord to save it (?wait=true), so its id comes back. Nobody is pinged: mentions in the words are
// shown but never notify. Execute Webhook takes no nonce and a webhook cannot list messages, so a lost answer
// is handed to a person (canFindExisting).
import { discord as DISCORD_CAPS } from '../capabilities/discord';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import { altTexts } from '../meta/shared';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { ApiError, fileName, kindForStatus, platformError, readMedia, refusal, type ApiPhase, type Who } from '../webapi';
import { discordApi, type DiscordWebhook } from './api';

const WHO: Who = { prefix: 'discord', label: 'Discord' };
const FILES_MAX = DISCORD_CAPS.postTypes.find((t) => t.type === 'feed_image')!.media.max;
/** 25 MiB for the whole request comes from a summary of Discord's docs. unverified */
const REQUEST_MAX = 26_214_400;

/** What Own Your Post keeps for a connected channel (sealed at rest by the app). */
export interface DiscordTokens {
  webhookId: string;
  webhookToken: string;
  channelId: string;
  guildId?: string;
  obtainedAt: number;
}

export interface DiscordSession { webhookId: string; webhookToken: string; guildId?: string }
export type DiscordSessionProvider = (accountId: string) => Promise<DiscordSession>;
export interface DiscordConnectorOptions { sessions: DiscordSessionProvider; fetch?: Fetch; mediaFetch?: Fetch; now?: () => number }

interface MessageOut { id?: unknown; channel_id?: unknown }

export class DiscordConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  private readonly now: () => number;
  readonly canFindExisting = false;

  constructor(private readonly opts: DiscordConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
    this.now = opts.now ?? Date.now;
  }

  capabilities(): PlatformCapabilities { return DISCORD_CAPS; }

  async connectUrl(): Promise<string> { throw new Error('A Discord channel is connected by pasting its webhook address on the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Discord webhooks have no sign-in screen.'); }
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  /** The owner deletes the webhook in the channel's settings. */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] {
    const out = validateTarget(DISCORD_CAPS, target);
    const total = target.media.reduce((n, m) => n + m.bytes, 0);
    if (total > REQUEST_MAX) out.push({ code: 'media.too_large_total', severity: 'error', field: 'media', message: 'Discord takes up to 25 MB of photos in one post. Remove some or make them smaller.' });
    return out;
  }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Discord as they are.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_video', 'Own Your Post publishes one video on its own to Discord, and this post has more with it.', 'Keep one video, or only photos, then press Retry.') };
    }
    if (media.length > FILES_MAX) {
      return { ok: false, error: refusal(WHO, 'too_many_photos', `Discord takes up to ${FILES_MAX} files in a post, and this one has ${media.length}.`, `Remove ${media.length - FILES_MAX}, then press Retry.`) };
    }
    const text = lfOnly(target.caption).trim();
    // Words are shown as written; no @everyone, role or person in them is notified.
    const payload: Record<string, unknown> = { allowed_mentions: { parse: [] }, ...(text ? { content: text } : {}) };
    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      const hook: DiscordWebhook = { id: s.webhookId, token: s.webhookToken };
      let body: FormData | string;
      if (!media.length) {
        body = JSON.stringify(payload);
      } else {
        const form = new FormData();
        const alts = altTexts(target.overrides.altText, media.length);
        const attachments: Record<string, unknown>[] = [];
        for (const [i, m] of media.entries()) {
          const name = fileName(m, i);
          form.set(`files[${i}]`, await readMedia(this.media, m), name);
          attachments.push({ id: i, filename: name, ...(alts[i] ? { description: alts[i]!.slice(0, 1024) } : {}) });
        }
        form.set('payload_json', JSON.stringify({ ...payload, attachments }));
        body = form;
      }
      phase = 'publish';
      const msg = await discordApi<MessageOut>(this.http, hook, '', { body, query: { wait: 'true' }, timeoutMs: 180_000 }, this.now());
      // The call went through, so an answer without an id may still have posted.
      if (typeof msg?.id !== 'string' || !msg.id) throw new Error('Discord answered without a message id');
      const permalink = linkFor(s, msg);
      return { ok: true, platformPostId: msg.id, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      return { ok: false, error: platformError(e, phase, WHO) };
    }
  }

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    try {
      const s = await this.opts.sessions(creds.accountId);
      if (!/^\d{15,22}$/.test(platformPostId)) return { state: 'not_found' };
      const msg = await discordApi<MessageOut>(this.http, { id: s.webhookId, token: s.webhookToken }, `/messages/${platformPostId}`, {}, this.now());
      // Only an answer about this very message is proof it is up.
      if (msg?.id !== platformPostId) return { state: 'processing' };
      const permalink = linkFor(s, msg);
      return { state: 'published', ...(permalink ? { permalink } : {}) };
    } catch (e) {
      // 10008 Unknown Message: the message is gone. A gone webhook is the account's trouble, not the post's.
      if (e instanceof ApiError && e.code === '10008') return { state: 'not_found' };
      return { state: 'processing', error: platformError(e, 'read', WHO) };
    }
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { ...(st.permalink ? { permalink: st.permalink } : {}) } : null;
  }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('A Discord webhook cannot be searched for a post that may already be up');
  }

  async fetchPostMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /** Delete Webhook Message: DELETE /webhooks/{id}/{token}/messages/{message.id}, 204. A message already gone (10008) counts as deleted. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    if (!/^\d{15,22}$/.test(platformPostId)) throw new Error('This is not a Discord message Own Your Post can delete.');
    const s = await this.opts.sessions(creds.accountId);
    try {
      await discordApi(this.http, { id: s.webhookId, token: s.webhookToken }, `/messages/${platformPostId}`, { method: 'DELETE' }, this.now());
    } catch (e) {
      if (!(e instanceof ApiError && e.code === '10008')) throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return platformError(raw.thrown, 'publish', WHO);
    const b = (raw.body ?? {}) as { message?: unknown };
    const status = raw.status ?? 0;
    return platformError(new ApiError(status, String(status), typeof b.message === 'string' ? b.message : '', kindForStatus(status)), 'prepare', WHO);
  }
}

/** A message's address, when the server is known. The address form is not in Discord's docs. unverified */
function linkFor(s: DiscordSession, m: MessageOut): string | undefined {
  return s.guildId && typeof m.channel_id === 'string' && typeof m.id === 'string'
    ? `https://discord.com/channels/${s.guildId}/${m.channel_id}/${m.id}` : undefined;
}
