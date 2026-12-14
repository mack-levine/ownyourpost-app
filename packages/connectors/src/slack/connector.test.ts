// Contract tests: the Slack connector and the token check against a doc-shaped fake. No network.
import { describe, expect, it } from 'vitest';
import type { TargetInput } from '../types';
import { checkSlackToken, SlackCheckError, slackUpload } from './api';
import { SlackConnector } from './connector';
import { FakeSlack } from './fake-slack';

const NOW = Date.UTC(2026, 11, 2, 15, 0);

function setup() {
  const api = new FakeSlack();
  const conn = new SlackConnector({ sessions: async () => ({ botToken: api.token, channelId: api.channelId }), fetch: api.fetch, now: () => NOW });
  return { api, conn, creds: { accountId: 'a', accessToken: async () => 'unused' } };
}
const photo = (n: number) => ({ assetId: `a${n}`, specKey: 'original', url: `https://storage.example.test/${n}.png?token=t`, mime: 'image/png', width: 1080, height: 1080, bytes: 3000 });
const video = { assetId: 'v1', specKey: 'original', url: 'https://storage.example.test/v.mp4?token=t', mime: 'video/mp4', width: 1080, height: 1920, bytes: 3000, durationMs: 20_000 };
const target = (caption: string, extra: Partial<TargetInput> = {}): TargetInput => ({
  targetId: 't1', accountId: 'a', postType: 'text', caption, overrides: {}, media: [], disclosure: {}, scheduledAt: new Date(NOW).toISOString(), ...extra,
});

describe('Slack token check', () => {
  it('accepts a bot token for the workspace and says why one cannot be used', async () => {
    const { api } = setup();
    expect(await checkSlackToken({ botToken: api.token, channelId: api.channelId, fetch: api.fetch })).toEqual({ teamId: 'T0123', team: "Pine Hill's", botUserId: 'U0BOT' });
    const why = async (botToken: string, channelId = api.channelId) => { try { await checkSlackToken({ botToken, channelId, fetch: api.fetch }); return 'none'; } catch (e) { return (e as SlackCheckError).problem; } };
    expect(await why('xoxp-1111111111-user-token')).toBe('bad_token');
    expect(await why(`${api.token}x`)).toBe('bad_token');
    expect(await why(api.token, '#general')).toBe('bad_channel');
    api.fail('auth.test', { status: 503, body: {} });
    expect(await why(api.token)).toBe('down');
  });

  it('never sends a file anywhere but Slack', async () => {
    const { api } = setup();
    await expect(slackUpload(api.fetch, 'https://evil.example.test/upload', new Blob(['x']))).rejects.toThrow(/not on slack\.com/);
    await expect(slackUpload(api.fetch, 'http://files.slack.com/upload/v1/F01', new Blob(['x']))).rejects.toThrow(/not on slack\.com/);
  });
});

describe('Slack publishing', () => {
  it('posts words and looks up the link', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('Mail day\r\n'))).toEqual({
      ok: true, state: 'published', platformPostId: 'C0123456789:1764687600.000001', permalink: 'https://pinehill.slack.com/archives/C0123456789/p1764687600000001',
    });
    expect(api.calls[0]).toMatchObject({ step: 'chat.postMessage', fields: { channel: api.channelId, text: 'Mail day' } });
  });

  it('uploads photos, then shares them in one message with the words', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Two', { postType: 'feed_image', media: [photo(1), photo(2)], overrides: { altText: ['Envelope'] } }));
    expect(r).toEqual({ ok: true, state: 'published', platformPostId: 'file:F01' });
    expect(api.steps()).toEqual(['files.getUploadURLExternal', 'upload', 'files.getUploadURLExternal', 'upload', 'files.completeUploadExternal']);
    expect(api.uploads.get('F01')).toMatchObject({ filename: 'sentstamp-1.png', alt: 'Envelope', received: 3000 });
    expect(api.messages).toEqual([{ ts: expect.any(String), channel: api.channelId, text: 'Two', files: ['F01', 'F02'] }]);
  });

  it('posts one video', async () => {
    const { api, conn, creds } = setup();
    expect(await conn.publish(creds, target('', { postType: 'video', media: [video] }))).toMatchObject({ ok: true });
    expect(api.messages[0]).toMatchObject({ files: ['F01'] });
    expect(api.messages[0]).not.toHaveProperty('text');
  });

  it('a bot not in the channel says so; a lost token asks for reconnecting; a 429 waits', async () => {
    const { api, conn, creds } = setup();
    api.inChannel = false;
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'slack.permission_missing', affectsAccount: true, mayHavePublished: false } });
    api.inChannel = true;
    api.fail('chat.postMessage', { status: 200, body: { ok: false, error: 'token_revoked' } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'slack.token_expired' } });
    api.fail('chat.postMessage', { status: 429, body: { ok: false, error: 'ratelimited' }, headers: { 'retry-after': '30' } });
    expect(await conn.publish(creds, target('x'))).toMatchObject({ ok: false, error: { code: 'slack.rate_limited', retryAfterMs: 30_000, mayHavePublished: false } });
  });

  it('a failed upload posts nothing; a lost answer at the sharing step may have posted', async () => {
    const { api, conn, creds } = setup();
    expect(conn.canFindExisting).toBe(false);
    api.fail('upload', { status: 500, body: {} });
    expect(await conn.publish(creds, target('P', { postType: 'feed_image', media: [photo(1)] }))).toMatchObject({ ok: false, error: { class: 'retryable', mayHavePublished: false } });
    api.fail('files.completeUploadExternal', { status: 0, throw: true, afterWrite: true });
    expect(await conn.publish(creds, target('P', { postType: 'feed_image', media: [photo(1)] }))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    api.fail('chat.postMessage', { status: 200, body: { ok: true } }, { status: 200, body: {} });
    expect(await conn.publish(creds, target('No ts'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
    // A success code with an answer that cannot be read is not a refusal.
    expect(await conn.publish(creds, target('Unreadable'))).toMatchObject({ ok: false, error: { mayHavePublished: true } });
  });

  it('checks words against Slack advice', () => {
    const { conn } = setup();
    expect(conn.validate(target('x'.repeat(4001))).map((r) => r.code)).toContain('caption.too_long');
  });
});

describe('Slack delete', () => {
  it('deletes a words-only message with chat.delete; one already gone counts as deleted; a refusal is thrown', async () => {
    const { api, conn, creds } = setup();
    const r = await conn.publish(creds, target('Kiln day'));
    if (!r.ok) throw new Error('publish failed');
    await conn.deletePost(creds, r.platformPostId);
    expect(api.messages).toEqual([]);
    expect(api.calls.at(-1)).toMatchObject({ step: 'chat.delete', fields: { channel: api.channelId } });
    await conn.deletePost(creds, r.platformPostId);
    api.fail('chat.delete', { status: 200, body: { ok: false, error: 'cant_delete_message' } });
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toThrow();
  });

  it('leaves a post with files to the owner', async () => {
    const { conn, creds } = setup();
    const r = await conn.publish(creds, target('Kiln day', { postType: 'feed_image', media: [photo(1)] }));
    if (!r.ok) throw new Error('publish failed');
    await expect(conn.deletePost(creds, r.platformPostId)).rejects.toThrow(/in Slack/);
  });
});
