// Telegram connector: words, one photo, an album of 2 to 10 photos, or one video, posted by the owner's own bot
// to their channel. Platform notes: docs/platforms/telegram.md (2026-12-02). Every file is uploaded, so
// Telegram never fetches Own Your Post's storage. Telegram has no idempotency key and a bot cannot read a
// channel's history, so a lost answer is handed to a person (canFindExisting) and a post is not read back.
import { telegram as TELEGRAM_CAPS } from '../capabilities/telegram';
import type { Fetch } from '../bluesky/xrpc';
import { lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { mediaKind, validateTarget } from '../validate';
import { ApiError, fileName, kindForStatus, platformError, readMedia, refusal, type ApiPhase, type Who } from '../webapi';
import { telegramApi } from './api';

const WHO: Who = { prefix: 'telegram', label: 'Telegram' };
const PHOTOS_MAX = TELEGRAM_CAPS.postTypes.find((t) => t.type === 'feed_image')!.media.max;
const UPLOAD_TIMEOUT_MS = 180_000;

/** What Own Your Post keeps for a connected channel (sealed at rest by the app). */
export interface TelegramTokens {
  botToken: string;
  botId: string;
  chatId: string;
  chatUsername?: string;
  obtainedAt: number;
}

export interface TelegramSession { botToken: string; chatId: string; chatUsername?: string }
export type TelegramSessionProvider = (accountId: string) => Promise<TelegramSession>;

export interface TelegramConnectorOptions { sessions: TelegramSessionProvider; fetch?: Fetch; mediaFetch?: Fetch }

interface Message { message_id?: unknown; chat?: { id?: unknown } }

export class TelegramConnector implements Connector {
  private readonly http: Fetch;
  private readonly media: Fetch;
  readonly canFindExisting = false;

  constructor(private readonly opts: TelegramConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.media = opts.mediaFetch ?? this.http;
  }

  capabilities(): PlatformCapabilities { return TELEGRAM_CAPS; }

  async connectUrl(): Promise<string> { throw new Error('A Telegram channel is connected by pasting its bot token on the Accounts page.'); }
  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> { throw new Error('Telegram has no sign-in screen.'); }
  /** A bot token does not run out. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }
  /** The owner removes the bot from the channel, or asks @BotFather for a new token. */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] {
    const out = validateTarget(TELEGRAM_CAPS, target);
    // "The photo's width and height must not exceed 10000 in total."
    target.media.forEach((m, i) => {
      if (mediaKind(m.mime) === 'image' && m.width + m.height > 10_000) {
        out.push({ code: 'media.too_large_dimensions', severity: 'error', field: `media[${i}]`, message: 'Telegram takes photos whose width and height add up to 10,000 pixels at most.' });
      }
    });
    return out;
  }

  async prepareMedia(): Promise<Rendition> { throw new Error('Own Your Post sends photos and videos to Telegram as they are.'); }
  async readQuota() { return []; }

  async publish(creds: AccountCredentials, target: TargetInput): Promise<PublishResult> {
    const media = target.media;
    const videos = media.filter((m) => mediaKind(m.mime) === 'video').length;
    if (videos && media.length > 1) {
      return { ok: false, error: refusal(WHO, 'one_video', 'Own Your Post publishes one video on its own to Telegram, and this post has more with it.', 'Keep one video, or only photos, then press Retry.') };
    }
    if (media.length > PHOTOS_MAX) {
      return { ok: false, error: refusal(WHO, 'too_many_photos', `Telegram takes up to ${PHOTOS_MAX} photos in a post, and this one has ${media.length}.`, `Remove ${media.length - PHOTOS_MAX}, then press Retry.`) };
    }
    const text = lfOnly(target.caption).trim();
    let phase: ApiPhase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      let sent: Message;
      if (!media.length) {
        phase = 'publish';
        sent = await telegramApi<Message>(this.http, s.botToken, 'sendMessage', { chat_id: s.chatId, text });
      } else if (media.length === 1) {
        const m = media[0]!;
        const isVideo = mediaKind(m.mime) === 'video';
        const form = new FormData();
        form.set('chat_id', s.chatId);
        if (text) form.set('caption', text);
        form.set(isVideo ? 'video' : 'photo', await readMedia(this.media, m), fileName(m, 0));
        if (isVideo) {
          form.set('supports_streaming', 'true');
          if (m.width) form.set('width', String(m.width));
          if (m.height) form.set('height', String(m.height));
          if (m.durationMs) form.set('duration', String(Math.round(m.durationMs / 1000)));
        }
        phase = 'publish';
        sent = await telegramApi<Message>(this.http, s.botToken, isVideo ? 'sendVideo' : 'sendPhoto', form, UPLOAD_TIMEOUT_MS);
      } else {
        const form = new FormData();
        form.set('chat_id', s.chatId);
        const items: Record<string, string>[] = [];
        for (const [i, m] of media.entries()) {
          form.set(`p${i}`, await readMedia(this.media, m), fileName(m, i));
          items.push({ type: 'photo', media: `attach://p${i}`, ...(i === 0 && text ? { caption: text } : {}) });
        }
        form.set('media', JSON.stringify(items));
        phase = 'publish';
        const album = await telegramApi<Message[]>(this.http, s.botToken, 'sendMediaGroup', form, UPLOAD_TIMEOUT_MS);
        sent = Array.isArray(album) ? (album[0] ?? {}) : {};
      }
      // The call went through, so an answer without a message may still have posted.
      if (typeof sent?.message_id !== 'number') throw new Error('Telegram answered without a message');
      const chat = typeof sent.chat?.id === 'number' ? String(sent.chat.id) : s.chatId;
      const permalink = s.chatUsername ? `https://t.me/${s.chatUsername}/${sent.message_id}` : undefined;
      return { ok: true, platformPostId: `${chat}:${sent.message_id}`, ...(permalink ? { permalink } : {}), state: 'published' };
    } catch (e) {
      return { ok: false, error: platformError(e, phase, WHO) };
    }
  }

  /** Telegram cannot be asked about a channel post; once accepted, it is up. */
  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    const s = await this.opts.sessions(creds.accountId).catch(() => null);
    const id = platformPostId.split(':')[1];
    const permalink = s?.chatUsername && id ? `https://t.me/${s.chatUsername}/${id}` : undefined;
    return { state: 'published', ...(permalink ? { permalink } : {}) };
  }

  async readBack(): Promise<{ permalink?: string } | null> { return null; }

  async findExisting(): Promise<{ platformPostId: string; permalink?: string } | null> {
    throw new Error('Telegram cannot be searched for a post that may already be up');
  }

  async fetchPostMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }
  async fetchAccountMetrics(): Promise<Record<string, MetricValue[]>> { return {}; }

  /**
   * deleteMessage on the channel post (chat:message id). Telegram only deletes a message sent less than 48 hours
   * ago, and only one message: an album's other photos stay, so the web app offers this for single posts only.
   * A message already gone counts as deleted.
   */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const [chat, id] = platformPostId.split(':');
    if (!chat || !id || !/^\d+$/.test(id)) throw new Error('This is not a Telegram post Own Your Post can delete.');
    const s = await this.opts.sessions(creds.accountId);
    try {
      await telegramApi(this.http, s.botToken, 'deleteMessage', { chat_id: chat, message_id: Number(id) });
    } catch (e) {
      if (!(e instanceof ApiError && /message to delete not found/i.test(e.message))) throw e;
    }
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return platformError(raw.thrown, 'publish', WHO);
    const b = (raw.body ?? {}) as { description?: unknown };
    const status = raw.status ?? 0;
    return platformError(new ApiError(status, String(status), typeof b.description === 'string' ? b.description : '', kindForStatus(status)), 'prepare', WHO);
  }
}
