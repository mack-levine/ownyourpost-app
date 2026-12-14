// Contract tests: the Telegram connector and the channel check against a doc-shaped fake. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { checkTelegramChannel, isBotToken, telegramChatRef, TelegramCheckError } from './api';
import { TelegramConnector } from './connector';
import { FakeTelegram } from './fake-telegram';

const NOW = Date.UTC(2026, 11, 2, 15, 0);

function setup() {
  const api = new FakeTelegram();
  const conn = new TelegramConnector({ sessions: async () => ({ botToken: api.token, chatId: String(api.chatId), ...(api.chatUsername ? { chatUsername: api.chatUsername } : {}) }), fetch: api.fetch });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.jpg?token=t`, mime: 'image/jpeg', width: 1080, height: 1350, bytes: 2048 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 2048, durationMs: 20_400 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});
const problem = async (p: Promise<unknown>) => { try { await p; return 'none'; } catch (e) { return e instanceof TelegramCheckError ? e.problem : 'other'; } };

describe('Telegram channel check', () => {
  it('reads tokens and channel names strictly', () => {
    expect(isBotToken('7123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_x')).toBe(true);
    for (const bad of ['', 'abc', '123:short', '7123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/../x']) expect(isBotToken(bad)).toBe(false);
    expect(telegramChatRef('@PineHillPottery')).toBe('@PineHillPottery');
    expect(telegramChatRef('pinehillpottery')).toBe('@pinehillpottery');
    expect(telegramChatRef('-1001234567890')).toBe('-1001234567890');
    expect(telegramChatRef('t.me/pinehill')).toBeNull();
  });

  it('accepts a channel where the bot is an administrator that may post', async () => {
    const { api } = setup();
    expect(await checkTelegramChannel({ botToken: api.token, chat: '@pinehillpottery', fetch: api.fetch })).toEqual({
      botId: '7123456789', botUsername: 'zip_poster_bot', chatId: '-1001234567890', chatTitle: "Pine Hill Pottery", chatUsername: 'pinehillpottery',
    });
    expect(api.methods()).toEqual(['getMe', 'getChat', 'getChatMember']);
  });

  it('says why a token or channel cannot be used', async () => {
    const { api } = setup();
    const check = (o: Partial<{ botToken: string; chat: string }> = {}) => problem(checkTelegramChannel({ botToken: api.token, chat: 'pinehillpottery', fetch: api.fetch, ...o }));
    expect(await check({ botToken: '7123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })).toBe('bad_token');
    expect(await check({ chat: 'someoneelse' })).toBe('chat_not_found');
    api.botStatus = 'member';
    expect(await check()).toBe('not_admin');
    api.botStatus = 'administrator';
    api.canPost = false;
    expect(await check()).toBe('not_admin');
    api.canPost = true;
    api.chatType = 'supergroup';
    expect(await check()).toBe('not_channel');
    api.chatType = 'channel';
    api.fail('getMe', { status: 502, body: {} });
    expect(await check()).toBe('down');
  });
});

describe('Telegram publishing', () => {
  it('posts words', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Mail day\r\n'))).toEqual({ ok: true, state: 'published', platformPostId: '-1001234567890:41', permalink: 'https://t.me/pinehillpottery/41' });
    expect(api.calls[0]).toMatchObject({ method: 'sendMessage', fields: { chat_id: '-1001234567890', text: 'Mail day' } });
  });

  it('posts one photo with a caption, uploaded rather than fetched', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('One', { postType: 'feed_image', media: [photo(1)] }))).toMatchObject({ ok: true });
    expect(api.calls[0]).toMatchObject({ method: 'sendPhoto', fields: { caption: 'One' }, files: [{ name: 'photo', type: 'image/jpeg' }] });
  });

  it('posts several photos as one album, with the words on the first', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Album', { postType: 'feed_image', media: [photo(1), photo(2), photo(3)] }))).toMatchObject({ ok: true, platformPostId: '-1001234567890:41' });
    expect(api.messages.map((m) => m.caption)).toEqual(['Album', undefined, undefined]);
    expect(api.calls[0]!.files.map((f) => f.name)).toEqual(['p0', 'p1', 'p2']);
  });

  it('posts one video with its size and length', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Video', { postType: 'video', media: [video] }))).toMatchObject({ ok: true });
    expect(api.calls[0]).toMatchObject({ method: 'sendVideo', fields: { width: '1080', height: '1920', duration: '20', supports_streaming: 'true' } });
  });

  it('a private channel has no public link', async () => {
    const { api, conn, creds } = setup();
    api.chatUsername = undefined;
    const r = await conn.publish(creds, target('Hi'));
    expect(r).toEqual({ ok: true, state: 'published', platformPostId: '-1001234567890:41' });
  });

  it('a lost answer may have posted, and is left to a person: Telegram cannot be searched', async () => {
    const { api, conn, creds } = setup();
    expect(conn.canFindExisting).toBe(false);
    expect(conn.capabilities().canReadBackPost).toBe(false);
    api.fail('sendMessage', { status: 0, throw: true, afterWrite: true }, { status: 500, body: { ok: false, error_code: 500, description: 'Internal Server Error' } }, { status: 200, body: { ok: true, result: {} } }, { status: 200, body: {} });
    for (let i = 0; i < 4; i++) expect(await conn.publish(creds, target('Words'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    expect(api.messages).toHaveLength(1);
  });

  it('a bot removed from the channel asks for fixing; flood control waits as told', async () => {
    const { api, conn, creds } = setup();
    api.botStatus = 'left';
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'telegram.permission_missing', affectsAccount: true } });
    api.botStatus = 'administrator';
    api.fail('sendMessage', { status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'telegram.rate_limited', retryAfterMs: 7000, mayHavePublished: false } });
    api.fail('sendMessage', { status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: chat not found' } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'telegram.destination_gone' } });
  });

  it('checks caption length and photo size against Telegram limits', () => {
    const { conn } = setup();
    expect(conn.validate(target('x'.repeat(4097))).map((r) => r.code)).toContain('caption.too_long');
    expect(conn.validate(target('x'.repeat(1025), { postType: 'feed_image', media: [photo(1)] })).map((r) => r.code)).toContain('caption.too_long');
    expect(conn.validate(target('x', { postType: 'feed_image', media: [{ ...photo(1), width: 6000, height: 4500 }] })).map((r) => r.code)).toContain('media.too_large_dimensions');
  });
});

describe('Telegram delete', () => {
  it('deletes the channel message; one already gone counts as deleted; a refusal (too old) is thrown', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Kiln day'));
    if (!r.ok) throw new Error('publish failed');
    await conn.deletePost(creds, r.platformPostId);
    expect(api.messages).toEqual([]);
    expect(api.calls.at(-1)).toMatchObject({ method: 'deleteMessage', fields: { chat_id: String(api.chatId), message_id: 41 } });
    await conn.deletePost(creds, r.platformPostId);
    api.fail('deleteMessage', { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: message can't be deleted" } });
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toThrow(/can't be deleted/);
    await expect(conn.deletePost(creds, 'nonsense')).rejects.toThrow();
  });
});
