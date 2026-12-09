import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript, no type declarations
import { baseUrl, run } from './cli.mjs';

const KEY = { OWNYOURPOST_KEY: 'sst_test' };

function harness(answer: (url: string, init: RequestInit) => Response, env: Record<string, string> = KEY) {
  const calls: { url: string; init: RequestInit }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const go = (...argv: string[]) => run(argv, {
    env,
    fetch: async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer(url, init); },
    read: async () => Buffer.from([1, 2, 3]),
    out: (s: string) => out.push(s),
    err: (s: string) => err.push(s),
  });
  return { go, calls, out, err };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ownyourpost CLI', () => {
  it('saves a draft with the key, accounts and photos, and no time', async () => {
    const h = harness(() => json({ post: { id: 'p1', status: 'draft', caption: 'Kiln opens', scheduledAt: null, accounts: [] } }, 201));
    expect(await h.go('draft', 'Kiln opens', '--account', 'a1', '--account', 'a2', '--photo', 'm1')).toBe(0);
    expect(h.calls[0].url).toBe('https://ownyourpost.io/api/v1/posts');
    expect((h.calls[0].init.headers as Record<string, string>).authorization).toBe('Bearer sst_test');
    expect(JSON.parse(h.calls[0].init.body as string)).toEqual({ caption: 'Kiln opens', scheduledAt: null, accounts: [{ id: 'a1' }, { id: 'a2' }], media: ['m1'] });
    expect(h.out.join('\n')).toContain('Draft saved');
  });

  it('prints the refusal and its problems, and exits 1', async () => {
    const h = harness(() => json({ error: { code: 'invalid_post', message: 'Too long', problems: ['Bluesky: over 300 characters'] } }, 422));
    expect(await h.go('draft', 'x', '--account', 'a1', '--at', '2027-01-15T09:00:00-05:00')).toBe(1);
    expect(h.err.join('\n')).toBe('invalid_post: Too long\n  - Bluesky: over 300 characters');
  });

  it('uploads a photo as its bytes with the alt text', async () => {
    const h = harness(() => json({ media: { id: 'm9' } }, 201));
    expect(await h.go('upload', 'mug.PNG', '--alt', 'A blue mug')).toBe(0);
    expect(h.calls[0].url).toBe('https://ownyourpost.io/api/v1/media?alt=A+blue+mug');
    expect((h.calls[0].init.headers as Record<string, string>)['content-type']).toBe('image/png');
    expect(h.out[0]).toContain('--photo m9');
  });

  it('refuses before calling: no key, no account, a non-photo file, no alt text', async () => {
    const none = harness(() => json({}), {});
    expect(await none.go('accounts')).toBe(1);
    const h = harness(() => json({}));
    expect(await h.go('draft', 'x')).toBe(1);
    expect(await h.go('upload', 'notes.txt', '--alt', 'x')).toBe(1);
    expect(await h.go('upload', 'mug.jpg')).toBe(1);
    expect(none.calls.length + h.calls.length).toBe(0);
  });

  it('refuses an option the command does not take, before calling', async () => {
    const h = harness(() => json({}));
    expect(await h.go('draft', 'x', '--account', 'a1', '--from', '2027-01-01T00:00:00Z')).toBe(1);
    expect(await h.go('cancel', 'p1', '--account', 'a1')).toBe(1);
    expect(h.calls.length).toBe(0);
    expect(h.err[0]).toContain('does not take --from');
  });

  it('never prints the key, even when a server echoes it', async () => {
    const h = harness(() => json({ error: { code: 'bad', message: 'got Bearer sst_test' } }, 400));
    expect(await h.go('accounts')).toBe(1);
    expect(h.err.join('\n')).not.toContain('sst_test');
  });

  it('keeps the key out of shortened text too', async () => {
    const h = harness(() => json({ post: { id: 'p1', status: 'draft', caption: `${'x'.repeat(60)} sst_test`, accounts: [] } }));
    expect(await h.go('post', 'p1')).toBe(0);
    expect(h.out.join('\n')).not.toMatch(/sst_te/);
  });

  it('says so when the address answers with something other than the API, even an empty 200', async () => {
    for (const body of ['<html>sign in</html>', '']) {
      const h = harness(() => new Response(body, { status: 200 }));
      expect(await h.go('accounts')).toBe(1);
      expect(h.err[0]).toContain('did not answer like the Own Your Post API');
    }
  });

  it('refuses a stray argument, and gives JSON errors with --json', async () => {
    const h = harness(() => json({ error: { code: 'unknown_key', message: 'revoked' } }, 401));
    expect(await h.go('posts', 'p1')).toBe(1);
    expect(h.calls.length).toBe(0);
    expect(await h.go('accounts', '--json')).toBe(1);
    expect(JSON.parse(h.err[1])).toEqual({ error: { code: 'unknown_key', message: 'revoked' } });
  });

  it('sends the key over https only, except to this computer', () => {
    expect(baseUrl({})).toBe('https://ownyourpost.io/api/v1');
    expect(baseUrl({ OWNYOURPOST_URL: 'http://localhost:3000/' })).toBe('http://localhost:3000/api/v1');
    expect(() => baseUrl({ OWNYOURPOST_URL: 'http://posts.example' })).toThrow('https://');
  });
});
