// Contract tests: the Discord connector and the webhook check against a doc-shaped fake. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { checkDiscordWebhook, DiscordCheckError, parseDiscordWebhookUrl } from './api';
import { DiscordConnector } from './connector';
import { FakeDiscord } from './fake-discord';

const NOW = Date.UTC(2026, 11, 2, 15, 0);

function setup() {
  const api = new FakeDiscord();
  const conn = new DiscordConnector({ sessions: async () => ({ webhookId: api.webhookId, webhookToken: api.token, guildId: api.guildId }), fetch: api.fetch, now: () => NOW });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number, bytes = 4096) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.png?token=t`, mime: 'image/png', width: 1080, height: 1080, bytes });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 4096, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Discord webhook addresses', () => {
  it('takes only a webhook address on Discord itself', () => {
    const { api } = setup();
    expect(parseDiscordWebhookUrl(api.url)).toEqual({ id: api.webhookId, token: api.token });
    expect(parseDiscordWebhookUrl(`https://discordapp.com/api/v10/webhooks/${api.webhookId}/${api.token}`)).toEqual({ id: api.webhookId, token: api.token });
    for (const bad of [
      `http://discord.com/api/webhooks/${api.webhookId}/${api.token}`,
      `https://discord.com.evil.test/api/webhooks/${api.webhookId}/${api.token}`,
      `https://discord.com:8443/api/webhooks/${api.webhookId}/${api.token}`,
      `https://discord.com/api/webhooks/${api.webhookId}/${api.token}/slack`,
      'https://discord.com/channels/1/2', 'not a url',
    ]) expect(parseDiscordWebhookUrl(bad)).toBeNull();
  });

  it('checks a webhook and reads its channel; says why one cannot be used', async () => {
    const { api } = setup();
    expect(await checkDiscordWebhook({ url: api.url, fetch: api.fetch })).toEqual({ webhookId: api.webhookId, token: api.token, guildId: api.guildId, channelId: api.channelId, name: 'Own Your Post' });
    const why = async (url: string) => { try { await checkDiscordWebhook({ url, fetch: api.fetch }); return 'none'; } catch (e) { return (e as DiscordCheckError).problem; } };
    expect(await why(api.url.replace(/.$/, 'Q'))).toBe('bad_webhook');
    api.type = 2;
    expect(await why(api.url)).toBe('not_incoming');
    api.type = 1;
    api.fail('get_webhook', { status: 503, body: {} });
    expect(await why(api.url)).toBe('down');
  });
});

describe('Discord publishing', () => {
  it('posts words, waits for the message, and pings nobody', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('@everyone mail day'));
    expect(r).toEqual({ ok: true, state: 'published', platformPostId: '1400000000000000001', permalink: `https://discord.com/channels/${api.guildId}/${api.channelId}/1400000000000000001` });
    expect(api.calls[0]).toMatchObject({ step: 'execute', query: { wait: 'true' }, payload: { content: '@everyone mail day', allowed_mentions: { parse: [] } } });
  });

  it('posts photos as attachments, with their descriptions, in one message', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Two', { postType: 'feed_image', media: [photo(1), photo(2)], overrides: { altText: ['Envelope'] } }))).toMatchObject({ ok: true });
    expect(api.messages[0]!.files.map((f) => f.name)).toEqual(['files[0]', 'files[1]']);
    expect(api.messages[0]!.attachments).toEqual([{ id: 0, filename: 'sentstamp-1.png', description: 'Envelope' }, { id: 1, filename: 'sentstamp-2.png' }]);
    expect(api.messages[0]!.allowedMentions).toEqual({ parse: [] });
  });

  it('posts one video', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('', { postType: 'video', media: [video] }))).toMatchObject({ ok: true });
    expect(api.messages[0]!.files).toEqual([{ name: 'files[0]', type: 'video/mp4', size: 4096 }]);
  });

  it('a deleted webhook asks for connecting again; a 429 waits as told', async () => {
    const { api, conn, creds } = setup();
    api.fail('execute', { status: 429, body: { message: 'You are being rate limited.', retry_after: 1.5, global: false } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'discord.rate_limited', retryAfterMs: 1500, mayHavePublished: false } });
    api.deleted = true;
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'discord.destination_gone', affectsAccount: true, mayHavePublished: false } });
  });

  it('a lost answer may have posted, and is left to a person: a webhook cannot be searched', async () => {
    const { api, conn, creds } = setup();
    expect(conn.canFindExisting).toBe(false);
    api.fail('execute', { status: 0, throw: true, afterWrite: true }, { status: 500, body: { message: 'Internal Server Error', code: 0 } }, { status: 200, body: {} });
    for (let i = 0; i < 3; i++) expect(await conn.publish(creds, target('Words'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
  });

  it('reads a post back by its id, and says when it is gone', async () => {
    const { api, conn, creds } = setup();
    await conn.publish(creds, target('Hi'));
    expect(await conn.readBack(creds, '1400000000000000001')).toEqual({ permalink: `https://discord.com/channels/${api.guildId}/${api.channelId}/1400000000000000001` });
    expect(await conn.getStatus(creds, '1400000000000000099')).toEqual({ state: 'not_found' });
    api.fail('get_message', { status: 200, body: {} });
    expect(await conn.readBack(creds, '1400000000000000001')).toBeNull();
  });

  it('checks words and the size of the whole post', () => {
    const { conn } = setup();
    expect(conn.validate(target('x'.repeat(2001))).map((r) => r.code)).toContain('caption.too_long');
    expect(conn.validate(target('x', { postType: 'feed_image', media: [photo(1, 15_000_000), photo(2, 15_000_000)] })).map((r) => r.code)).toContain('media.too_large_total');
  });
});

describe('Discord delete', () => {
  it('deletes the webhook message; one already gone counts as deleted; other refusals are thrown', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Kiln day'));
    if (!r.ok) throw new Error('publish failed');
    await conn.deletePost(creds, r.platformPostId);
    expect(api.messages).toEqual([]);
    expect(api.steps().at(-1)).toBe('delete_message');
    await conn.deletePost(creds, r.platformPostId);
    api.fail('delete_message', { status: 403, body: { message: 'Missing Permissions', code: 50013 } });
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toThrow();
    await expect(conn.deletePost(creds, '../x')).rejects.toThrow();
  });
});
