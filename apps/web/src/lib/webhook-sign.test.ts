import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkWebhookUrl } from './webhook-url';
import { newWebhookSecret, signatureFor, verifySignature } from './webhook-sign';

describe('webhook signatures', () => {
  const secret = 'whsec_test-secret-for-signing-only';
  const body = '{"id":"e1","type":"post.published"}';

  it('signs "<t>.<body>" with HMAC-SHA256, the way docs/api.md tells receivers to check it', () => {
    const header = signatureFor(secret, body, 1_765_000_000);
    const expected = createHmac('sha256', secret).update(`1765000000.${body}`).digest('hex');
    expect(header).toBe(`t=1765000000,v1=${expected}`);
  });

  it('a receiver accepts a fresh, matching signature and refuses a changed body, another secret, or an old time', () => {
    const header = signatureFor(secret, body, 1_765_000_000);
    expect(verifySignature(secret, body, header, 1_765_000_100)).toBe(true);
    expect(verifySignature(secret, body.replace('published', 'failed'), header, 1_765_000_100)).toBe(false);
    expect(verifySignature('whsec_other', body, header, 1_765_000_100)).toBe(false);
    expect(verifySignature(secret, body, header, 1_765_000_000 + 301)).toBe(false);
    expect(verifySignature(secret, body, null, 1_765_000_000)).toBe(false);
    expect(verifySignature(secret, body, 't=x,v1=zz', 1_765_000_000)).toBe(false);
  });

  it('makes long random secrets', () => {
    const a = newWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(newWebhookSecret()).not.toBe(a);
  });
});

describe('webhook address check', () => {
  const resolvesTo = (...addresses: string[]) => async () => addresses.map((address) => ({ address }));
  const fails = async () => { throw new Error('ENOTFOUND'); };

  it('takes a public https address', async () => {
    expect(await checkWebhookUrl(' https://hooks.example.com/sentstamp#x ', resolvesTo('93.184.215.14'))).toEqual({ url: 'https://hooks.example.com/sentstamp' });
  });

  it.each([
    ['http://hooks.example.com/', 'https'],
    ['https://user:pw@hooks.example.com/', 'username'],
    ['not a url', 'full address'],
    ['https://localhost/', 'public internet'],
    ['https://printer.local/', 'public internet'],
    ['https://127.0.0.1/', 'public internet'],
    ['https://[::1]/', 'public internet'],
    ['https://169.254.169.254/latest/meta-data', 'public internet'],
    ['https://[fec0::1]/', 'public internet'],
  ])('refuses %s', async (raw, words) => {
    const r = await checkWebhookUrl(raw, resolvesTo('93.184.215.14'));
    expect('error' in r && r.error).toMatch(new RegExp(words, 'i'));
  });

  it('refuses a name that points at a private address, or any of several', async () => {
    expect(await checkWebhookUrl('https://sneaky.example.com/', resolvesTo('10.0.0.5'))).toHaveProperty('error');
    expect(await checkWebhookUrl('https://sneaky.example.com/', resolvesTo('93.184.215.14', '192.168.1.1'))).toHaveProperty('error');
    expect(await checkWebhookUrl('https://missing.example.com/', fails)).toHaveProperty('error');
  });
});
