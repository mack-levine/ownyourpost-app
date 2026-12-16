// Keyword rules, webhook checks and the Own Your Email client, without a database or a network.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commentWord, explainMatch, normalizeKeyword, renderReply, replyProblems, captionProblems } from './keyword';
import { parseWebhook, signatureValid, verifyChallenge } from './meta-webhook';
import { bodyDigest, EmailClient, EmailError, signRequest, trustedOrigins } from './email-client';
import { MetaReplyTransport } from './transport';

const CONTRACT = JSON.parse(readFileSync(new URL('../../../docs/contracts/replies-v1.json', import.meta.url), 'utf8'));

describe('keyword rules', () => {
  it.each([
    [' MENU! ', true], ['menu', true], ['Menu.', true], ['menu 🍪', true], ['ＭＥＮＵ', true], ['#menu', true], ['"Menu"', true],
    ['menuboard', false], ['no menu please', false], ['me nu', false], ['MENÚ', false], ['', false], ['menu menu', false],
  ])('%j matches MENU: %s', (comment, ok) => {
    expect(commentWord(comment) === 'MENU').toBe(ok);
    expect(explainMatch(comment, 'menu').matches).toBe(ok);
  });
  it('explains near misses in plain words', () => {
    expect(explainMatch('menuboard', 'MENU').why).toMatch(/contains MENU but isn’t the same word/);
    expect(explainMatch('no menu please', 'MENU').why).toMatch(/just the word MENU/);
  });
  it('keywords are 2 to 30 ASCII letters or digits', () => {
    expect(normalizeKeyword(' menu ')).toBe('MENU');
    expect(normalizeKeyword('m')).toBeNull();
    expect(normalizeKeyword('two words')).toBeNull();
    expect(normalizeKeyword('MENÚ')).toBeNull();
  });
  it('the reply resolves {offer_link} to the exact campaign URL and warns about problems', () => {
    const url = 'http://localhost:4455/r/abcdefghijklmnopqrstuv';
    expect(renderReply('Here’s this week’s cookie menu 🍪 {offer_link}', url)).toBe(`Here’s this week’s cookie menu 🍪 ${url}`);
    expect(replyProblems('Here is the menu', url)[0]).toMatch(/offer_link/);
    expect(replyProblems('{offer_link} {offer_link}', url)[0]).toMatch(/once/);
    expect(replyProblems('Menu {offer_link} or https://evil.example', url)[0]).toMatch(/other web addresses/);
    expect(captionProblems('Comment MENU and I’ll send you the menu', 'menu')).toEqual([]);
    expect(captionProblems('New cookies this week!', 'menu')[0]).toMatch(/doesn’t mention MENU/);
  });
});

describe('Meta webhook', () => {
  const secret = 'app-secret-test-only';
  const sign = (raw: string) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  const body = (changes: unknown[], account = '1001') => JSON.stringify({ object: 'instagram', entry: [{ id: account, time: 1, changes }] });
  const c = (id: string, text: string, from = '555', extra: Record<string, unknown> = {}) => ({ field: 'comments', value: { id, text, from: { id: from, username: 'someone' }, media: { id: '91001', media_product_type: 'FEED' }, ...extra } });

  it('answers the verification challenge only for the right token', () => {
    const p = (t: string) => new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': '1158201444' });
    expect(verifyChallenge(p('right-token'), 'right-token')).toBe('1158201444');
    expect(verifyChallenge(p('wrong-token'), 'right-token')).toBeNull();
    expect(verifyChallenge(p(''), '')).toBeNull();
  });
  it('checks the signature over the raw bytes before anything is read', () => {
    const raw = body([c('1', 'MENU')]);
    expect(signatureValid(Buffer.from(raw), sign(raw), secret)).toBe(true);
    expect(signatureValid(Buffer.from(raw + ' '), sign(raw), secret)).toBe(false);
    expect(signatureValid(Buffer.from(raw), sign(raw).replace(/.$/, '0'), secret)).toBe(sign(raw).endsWith('0'));
    expect(signatureValid(Buffer.from(raw), null, secret)).toBe(false);
    expect(signatureValid(Buffer.from('x'.repeat(300_000)), sign('x'.repeat(300_000)), secret)).toBe(false);
  });
  it('reads batched, mixed events: comments stored minimally, the rest skipped', () => {
    const raw = JSON.stringify({ object: 'instagram', entry: [
      { id: '1001', changes: [c('11', ' MENU! '), c('12', 'menuboard'), c('13', 'MENU', '1001'), c('14', 'MENU', '556', { parent_id: '11' }), { field: 'mentions', value: {} }] },
      { id: '1001', changes: [c('15', 'MENU', '557', { media: { id: '91001', media_product_type: 'AD', ad_id: '9' } })] },
      { id: 'bad', changes: [c('16', 'MENU')] },
    ] });
    const out = parseWebhook(Buffer.from(raw), 'k');
    expect(out.comments.map((x) => [x.comment, x.word, x.fromOwner, x.parent])).toEqual([['11', 'MENU', false, null], ['12', 'MENUBOARD', false, null], ['13', 'MENU', true, null], ['14', 'MENU', false, '11']]);
    expect(out.skipped).toBe(3);
    expect(JSON.stringify(out)).not.toMatch(/someone|555/);
    expect(() => parseWebhook(Buffer.from('{"object":"page","entry":[]}'), 'k')).toThrow();
    expect(() => parseWebhook(Buffer.from('nope'), 'k')).toThrow();
  });
});

describe('Own Your Email client', () => {
  it('matches the shared contract test vector', () => {
    const v = CONTRACT.signing.vector;
    expect(bodyDigest(v.body)).toBe(v.body_sha256);
    expect(signRequest(v.secret, { method: v.method, path: v.path, timestamp: v.timestamp, nonce: v.nonce, digest: v.body_sha256 })).toBe(v.signature);
  });
  it('trusts only configured origins; loopback only when allowed', () => {
    expect(trustedOrigins('https://mail.example.test, http://localhost:4455, https://x.test/path, https://u:p@y.test, ftp://z.test')).toEqual(['https://mail.example.test']);
    expect(trustedOrigins('http://localhost:4455,http://127.0.0.1:4455', true)).toEqual(['http://localhost:4455', 'http://127.0.0.1:4455']);
    expect(trustedOrigins('http://10.0.0.5:4455', true)).toEqual([]);
  });
  it('refuses untrusted destinations without making a request, and never follows redirects', async () => {
    const seen: RequestInit[] = [];
    const client = new EmailClient({ trusted: ['https://mail.example.test'], fetch: async (_u, init) => { seen.push(init!); return new Response('{}', { status: 302, headers: { location: 'https://evil.test' } }); }, sleep: async () => {} });
    await expect(client.pair('https://evil.test', 'oyrp_x', { origin: 'https://post.test', workspaceId: 'w', workspaceName: 'n' })).rejects.toMatchObject({ kind: 'untrusted' });
    expect(seen).toHaveLength(0);
    await expect(client.grant({ origin: 'https://mail.example.test', keyId: 'oyrk_abcdefgh', secret: 'c2VjcmV0' })).rejects.toBeInstanceOf(EmailError);
    expect(seen[0]!.redirect).toBe('error');
  });
  it('retries reads on outages, reports them honestly, and rejects campaigns pointing elsewhere', async () => {
    let n = 0;
    const flaky = new EmailClient({ trusted: ['https://mail.example.test'], sleep: async () => {}, fetch: async () => { n++; if (n < 3) throw new Error('down'); return Response.json({ grant: { status: 'active', brand: { name: 'B' }, list: { name: 'L' } } }); } });
    expect((await flaky.grant({ origin: 'https://mail.example.test', keyId: 'oyrk_abcdefgh', secret: 'c2VjcmV0' })).status).toBe('active');
    expect(n).toBe(3);
    const down = new EmailClient({ trusted: ['https://mail.example.test'], sleep: async () => {}, fetch: async () => { throw new Error('down'); } });
    await expect(down.read({ origin: 'https://mail.example.test', keyId: 'oyrk_abcdefgh', secret: 'c2VjcmV0' }, 'oyrc_abcdefghij')).rejects.toMatchObject({ kind: 'unreachable' });
    const sneaky = new EmailClient({ trusted: ['https://mail.example.test'], sleep: async () => {}, fetch: async () => Response.json({ campaign: { ref: 'oyrc_abcdefghij', status: 'active', revision: 1, offer_url: 'https://evil.test/r/abcdefghijklmnopqrst' }, created: true }) });
    await expect(sneaky.provision({ origin: 'https://mail.example.test', keyId: 'oyrk_abcdefgh', secret: 'c2VjcmV0' }, { destinationId: 'tgt_12345678', revision: 1, idempotencyKey: 'k-12345678', name: 'n', offer: { title: 't', body: 'b', resource_url: '', signup_text: '', signup: true } })).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('Meta transport', () => {
  it('cannot be built unless explicitly enabled for this deployment', () => {
    const o = { graphVersion: 'v27.0', tokenFor: async () => 't' };
    expect(() => new MetaReplyTransport({ ...o, enabled: false, env: { REPLIES_NATIVE_TRANSPORT: 'meta' } })).toThrow(/switched off/);
    expect(() => new MetaReplyTransport({ ...o, enabled: true, env: {} })).toThrow(/switched off/);
  });
  it('a missing sign-in is a refusal with no call made, never an unknown outcome', async () => {
    let calls = 0;
    const m = new MetaReplyTransport({ enabled: true, env: { REPLIES_NATIVE_TRANSPORT: 'meta' }, graphVersion: 'v27.0',
      tokenFor: async () => { throw new Error('none'); }, fetch: async () => { calls++; return new Response('{}'); } });
    expect(await m.send({ accountId: '1', commentId: '2', text: 'x' })).toEqual({ outcome: 'rejected', reason: 'the Instagram account needs connecting again' });
    expect(await m.commentCreatedAt('1', '2')).toBeNull();
    expect(calls).toBe(0);
  });
  it('maps answers: accepted, throttled (retry), refused, and unknown when the answer is lost', async () => {
    const make = (f: () => Promise<Response>) => new MetaReplyTransport({ enabled: true, env: { REPLIES_NATIVE_TRANSPORT: 'meta' }, graphVersion: 'v27.0', tokenFor: async () => 't', fetch: f });
    const req = { accountId: '1001', commentId: '11', text: 'hi' };
    expect(await make(async () => Response.json({ recipient_id: '1', message_id: 'm1' })).send(req)).toEqual({ outcome: 'accepted', messageId: 'm1' });
    expect((await make(async () => Response.json({ error: { code: 613 } }, { status: 400 })).send(req)).outcome).toBe('retry');
    expect((await make(async () => Response.json({ error: { code: 10 } }, { status: 403 })).send(req)).outcome).toBe('rejected');
    expect((await make(async () => { throw new Error('timeout'); }).send(req)).outcome).toBe('unknown');
    expect((await make(async () => new Response('', { status: 502 })).send(req)).outcome).toBe('unknown');
  });
});
