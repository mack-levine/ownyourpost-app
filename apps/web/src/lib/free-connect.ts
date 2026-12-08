import 'server-only';
import {
  ApiError, checkDiscordWebhook, checkSlackToken, checkTelegramChannel, DiscordCheckError, isBotToken, isSlackBotToken,
  isSlackChannelId, parseDiscordWebhookUrl, registerMastodonApp, SlackCheckError, TelegramCheckError,
  type DiscordTokens, type MastodonApp, type SlackTokens, type TelegramTokens,
} from '@sentstamp/connectors';
import { webEngine } from '@/lib/engine';
import { publicFetch } from '@/lib/public-fetch';
import { adminClient } from '@/lib/supabase/admin';
import { open, seal, tokenKey } from '@/lib/token-box';

// Connecting Mastodon, Telegram, Discord and Slack. Telegram, Discord and Slack are connected by pasting what
// The owner made on the platform (a bot token, a webhook address, an app token); each is checked with the
// platform before it is saved, sealed, and never shown again or logged. Mastodon signs in on the owner's own
// server; Own Your Post's registration there is kept per server.

export { PASTE_PLATFORMS as PASTED_PLATFORMS } from '@/lib/link-accounts';

/** Saves a checked connection and switches the account to posting by itself. Returns the notice to show. */
export async function saveConnection(userId: string, workspaceId: string, accountId: string, tokens: object): Promise<string> {
  const { error } = await adminClient().rpc('connect_account', {
    p_actor: userId, p_workspace_id: workspaceId, p_account_id: accountId,
    p_ciphertext: seal(tokenKey(), JSON.stringify(tokens), accountId),
  });
  if (error) return /owner_only/.test(error.message) ? 'owner_only' : /has_photo_posts/.test(error.message) ? 'has_photo_posts' : 'failed';
  // Marks the account healthy and puts back any posts that were held while it was disconnected.
  await webEngine().reconnected(accountId, { kind: 'user', id: userId });
  return 'connected';
}

const field = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

/** Whether the form carries something to connect with, for a pasted platform. */
export const pastedGiven = (platform: string, form: FormData) =>
  platform === 'telegram' ? !!field(form, 'bot_token')
    : platform === 'discord' ? !!field(form, 'webhook_url')
      : platform === 'slack' ? !!(field(form, 'bot_token') || field(form, 'channel_id')) : false;

/** A notice when what was pasted cannot be right, checked before anything is saved or sent; null when it may be. */
export function pastedLooksWrong(platform: string, form: FormData): string | null {
  if (platform === 'telegram') return isBotToken(field(form, 'bot_token')) ? null : 'telegram_bad_token';
  if (platform === 'discord') return parseDiscordWebhookUrl(field(form, 'webhook_url')) ? null : 'discord_bad_webhook';
  if (platform === 'slack') {
    if (!isSlackBotToken(field(form, 'bot_token'))) return 'slack_bad_token';
    return isSlackChannelId(field(form, 'channel_id')) ? null : 'slack_bad_channel';
  }
  return 'failed';
}

/** Checks what was pasted with the platform and returns what to keep, or the notice saying why not. */
export async function pastedTokens(platform: string, handle: string, form: FormData): Promise<{ tokens: object } | { notice: string }> {
  const wrong = pastedLooksWrong(platform, form);
  if (wrong) return { notice: wrong };
  const obtainedAt = Date.now();
  try {
    if (platform === 'telegram') {
      const botToken = field(form, 'bot_token');
      const c = await checkTelegramChannel({ botToken, chat: handle, fetch: publicFetch });
      const tokens: TelegramTokens = { botToken, botId: c.botId, chatId: c.chatId, obtainedAt, ...(c.chatUsername ? { chatUsername: c.chatUsername } : {}) };
      return { tokens };
    }
    if (platform === 'discord') {
      const c = await checkDiscordWebhook({ url: field(form, 'webhook_url'), fetch: publicFetch });
      const tokens: DiscordTokens = { webhookId: c.webhookId, webhookToken: c.token, channelId: c.channelId, obtainedAt, ...(c.guildId ? { guildId: c.guildId } : {}) };
      return { tokens };
    }
    const botToken = field(form, 'bot_token');
    const channelId = field(form, 'channel_id');
    const w = await checkSlackToken({ botToken, channelId, fetch: publicFetch });
    const tokens: SlackTokens = { botToken, channelId, teamId: w.teamId, obtainedAt };
    return { tokens };
  } catch (e) {
    if (e instanceof TelegramCheckError || e instanceof DiscordCheckError || e instanceof SlackCheckError) return { notice: `${platform}_${e.problem}` };
    return { notice: `${platform}_down` };
  }
}

const appKey = (host: string) => `mastodon_app:${host}`;

/** Own Your Post's registration on a Mastodon server for this return address: the saved one, or a new one. */
export async function mastodonAppFor(origin: string, redirectUri: string, website: string): Promise<MastodonApp> {
  const host = new URL(origin).host;
  const db = adminClient();
  const read = (row: unknown): MastodonApp | null => {
    const r = row as { client_id?: string; secret_ciphertext?: string } | null;
    if (!r?.client_id || !r.secret_ciphertext) return null;
    try { return { clientId: r.client_id, clientSecret: open(tokenKey(), r.secret_ciphertext, appKey(host)) }; } catch { return null; }
  };
  const saved = await db.rpc('engine_mastodon_app', { p_host: host, p_redirect_uri: redirectUri });
  if (saved.error) throw new Error(`engine_mastodon_app: ${saved.error.code}`);
  const known = read(saved.data);
  if (known) return known;
  // None saved, or one sealed with an earlier key that can no longer be opened: register again and keep it.
  const unreadable = (saved.data as { secret_ciphertext?: string } | null)?.secret_ciphertext;
  const app = await registerMastodonApp({ origin, redirectUri, website, fetch: publicFetch });
  const sealed = seal(tokenKey(), app.clientSecret, appKey(host));
  const kept = unreadable
    ? await db.rpc('replace_mastodon_app', { p_host: host, p_redirect_uri: redirectUri, p_client_id: app.clientId, p_ciphertext: sealed, p_old_ciphertext: unreadable })
    : await db.rpc('save_mastodon_app', { p_host: host, p_redirect_uri: redirectUri, p_client_id: app.clientId, p_ciphertext: sealed });
  if (kept.error) throw new Error(`save_mastodon_app: ${kept.error.code}`);
  // Two owners on the same server at once: the first saved wins and both use it. If what is saved still
  // cannot be opened, the sign-in cannot finish with it, so say so rather than use a registration not kept.
  const used = read(kept.data);
  if (!used) throw new Error('The saved Mastodon registration could not be read');
  return used;
}

/** The notice for a Mastodon server that refused or could not be reached. */
export const mastodonTrouble = (e: unknown) =>
  e instanceof ApiError && e.kind !== 'server' && e.kind !== 'rate' ? 'mastodon_refused' : 'mastodon_down';
