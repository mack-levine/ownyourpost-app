import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { FakeDiscord, DiscordConnector, type DiscordTokens } from '@sentstamp/connectors';
import type { SecretStore } from './bluesky-sessions';
import { discordSessions, isMastodonTokens, isSlackTokens, isTelegramTokens } from './free-sessions';
import { seal } from './token-box';

vi.mock('server-only', () => ({}));

const key = randomBytes(32);
const store = (rows: Record<string, string>): SecretStore => ({
  load: async (id) => (rows[id] ? { ciphertext: rows[id]!, version: 1 } : null),
  save: async () => true,
});

describe('saved connections for the four free platforms', () => {
  it('a saved Discord webhook posts; a missing one asks for connecting again', async () => {
    const api = new FakeDiscord();
    const tokens: DiscordTokens = { webhookId: api.webhookId, webhookToken: api.token, channelId: api.channelId, guildId: api.guildId, obtainedAt: 1 };
    const conn = new DiscordConnector({ sessions: discordSessions(store({ a: seal(key, JSON.stringify(tokens), 'a') }), key), fetch: api.fetch });
    const t = { targetId: 't', accountId: 'a', postType: 'text' as const, caption: 'Hi', overrides: {}, media: [], disclosure: {}, scheduledAt: '2026-12-02T15:00:00Z' };
    expect(await conn.publish({ accountId: 'a', accessToken: async () => '' }, t)).toMatchObject({ ok: true });
    expect(await conn.publish({ accountId: 'b', accessToken: async () => '' }, { ...t, accountId: 'b' })).toMatchObject({
      ok: false, error: { code: 'discord.token_expired', affectsAccount: true, mayHavePublished: false },
    });
  });

  it('a sealed record for another account is not read', async () => {
    const api = new FakeDiscord();
    const tokens: DiscordTokens = { webhookId: api.webhookId, webhookToken: api.token, channelId: api.channelId, obtainedAt: 1 };
    const conn = new DiscordConnector({ sessions: discordSessions(store({ a: seal(key, JSON.stringify(tokens), 'other') }), key), fetch: api.fetch });
    const t = { targetId: 't', accountId: 'a', postType: 'text' as const, caption: 'Hi', overrides: {}, media: [], disclosure: {}, scheduledAt: '2026-12-02T15:00:00Z' };
    expect(await conn.publish({ accountId: 'a', accessToken: async () => '' }, t)).toMatchObject({ ok: false, error: { code: 'discord.token_expired' } });
    expect(api.calls).toHaveLength(0);
  });

  it('checks the shape of each saved record', () => {
    expect(isMastodonTokens({ instance: 'https://mastodon.social', accountId: '1', username: 'z', accessToken: 't', obtainedAt: 1 })).toBe(true);
    expect(isMastodonTokens({ instance: 'http://10.0.0.1', accountId: '1', username: 'z', accessToken: 't' })).toBe(false);
    expect(isTelegramTokens({ botToken: 'x', botId: '1', chatId: '-100' })).toBe(true);
    expect(isTelegramTokens({ botToken: 'x', chatId: '-100' })).toBe(false);
    expect(isSlackTokens({ botToken: 'xoxb-1', channelId: 'C1', teamId: '' })).toBe(false);
  });
});
