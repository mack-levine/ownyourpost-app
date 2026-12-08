// Saved connections for Mastodon, Telegram, Discord and Slack, for the publishing engine. None of them runs
// out: a Mastodon token has no documented end date, and a bot token or webhook address works until the owner
// replaces or deletes it. When a platform stops accepting one, the account asks to be connected again.
import {
  ApiError, GraphError, type DiscordSessionProvider, type DiscordTokens, type MastodonSessionProvider, type MastodonTokens,
  type SlackSessionProvider, type SlackTokens,
  type TelegramSessionProvider, type TelegramTokens,
} from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { loadTokens as loadMeta, oncePerAccount } from './token-sessions';

/** As token-sessions' loader, but a missing or unreadable sign-in is these connectors' own "connect it again". */
async function loadTokens<T>(store: SecretStore, key: Buffer, accountId: string, label: string, isTokens: (v: unknown) => v is T) {
  try {
    return await loadMeta(store, key, accountId, label, isTokens);
  } catch (e) {
    if (e instanceof GraphError) throw new ApiError(401, 'no_saved_connection', e.message, 'auth');
    throw e;
  }
}

const strings = (...v: unknown[]) => v.every((x) => typeof x === 'string' && x.length > 0);

export const isMastodonTokens = (v: unknown): v is MastodonTokens => {
  const t = v as Partial<MastodonTokens> | null;
  return !!t && strings(t.instance, t.accountId, t.username, t.accessToken) && /^https:\/\/[a-z0-9.-]+$/.test(t.instance!);
};
export const isTelegramTokens = (v: unknown): v is TelegramTokens => {
  const t = v as Partial<TelegramTokens> | null;
  return !!t && strings(t.botToken, t.botId, t.chatId);
};
export const isDiscordTokens = (v: unknown): v is DiscordTokens => {
  const t = v as Partial<DiscordTokens> | null;
  return !!t && strings(t.webhookId, t.webhookToken, t.channelId);
};
export const isSlackTokens = (v: unknown): v is SlackTokens => {
  const t = v as Partial<SlackTokens> | null;
  return !!t && strings(t.botToken, t.channelId, t.teamId);
};

export const mastodonSessions = (store: SecretStore, key: Buffer): MastodonSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Mastodon', isMastodonTokens);
    return { instance: tokens.instance, accessToken: tokens.accessToken };
  });

export const telegramSessions = (store: SecretStore, key: Buffer): TelegramSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Telegram', isTelegramTokens);
    return { botToken: tokens.botToken, chatId: tokens.chatId, ...(tokens.chatUsername ? { chatUsername: tokens.chatUsername } : {}) };
  });

export const discordSessions = (store: SecretStore, key: Buffer): DiscordSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Discord', isDiscordTokens);
    return { webhookId: tokens.webhookId, webhookToken: tokens.webhookToken, ...(tokens.guildId ? { guildId: tokens.guildId } : {}) };
  });

export const slackSessions = (store: SecretStore, key: Buffer): SlackSessionProvider =>
  oncePerAccount(async (accountId) => {
    const { tokens } = await loadTokens(store, key, accountId, 'Slack', isSlackTokens);
    return { botToken: tokens.botToken, channelId: tokens.channelId };
  });
