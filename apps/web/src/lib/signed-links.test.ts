import { describe, expect, it, vi } from 'vitest';
import { batchSigner, LINK_TTL_SEC, LINK_WINDOW_SEC, linksFor } from './signed-links';

const WINDOW_MS = LINK_WINDOW_SEC * 1000;
const signAll = async (keys: string[]) => new Map(keys.map((k) => [k, `link-${k}`]));

describe('batchSigner', () => {
  it('sends keys asked for together in one call, each key once, and later keys in another', async () => {
    const signMany = vi.fn(signAll);
    const sign = batchSigner(signMany);
    expect(await Promise.all([sign('a'), sign('b'), sign('a')])).toEqual(['link-a', 'link-b', 'link-a']);
    expect(signMany.mock.calls).toEqual([[['a', 'b']]]);
    expect(await sign('c')).toBe('link-c');
    expect(signMany.mock.calls).toEqual([[['a', 'b']], [['c']]]);
  });

  it('rejects only the key storage has no link for', async () => {
    const sign = batchSigner(async () => new Map([['a', 'link-a']]));
    const [a, gone] = await Promise.allSettled([sign('a'), sign('gone')]);
    expect(a).toEqual({ status: 'fulfilled', value: 'link-a' });
    expect(gone.status).toBe('rejected');
  });

  it('rejects every key when storage fails', async () => {
    const sign = batchSigner(async () => { throw new Error('storage: down'); });
    const got = await Promise.allSettled([sign('a'), sign('b')]);
    expect(got.map((r) => r.status === 'rejected' && (r.reason as Error).message)).toEqual(['storage: down', 'storage: down']);
  });
});

describe('linksFor', () => {
  // Stands in for the saved links: one per key and window, stamped with when it stops working.
  function saved() {
    const links = new Map<string, string>();
    let made = 0;
    return async (key: string, window: number) => {
      const name = `${key}:${window}`;
      if (!links.has(name)) links.set(name, `${key}?made=${++made}`);
      return links.get(name)!;
    };
  }

  it('gives the same link for the whole window and a new one in the next', async () => {
    const link = saved();
    const start = 1000 * WINDOW_MS;
    const first = (await linksFor(['a'], link, start)).get('a');
    expect((await linksFor(['a'], link, start + WINDOW_MS - 1)).get('a')).toBe(first);
    expect((await linksFor(['a'], link, start + WINDOW_MS)).get('a')).not.toBe(first);
  });

  it('leaves out a key that failed and asks for each key once', async () => {
    const link = vi.fn(async (key: string) => { if (key === 'bad') throw new Error('no'); return `link-${key}`; });
    expect(await linksFor(['a', 'bad', 'a'], link)).toEqual(new Map([['a', 'link-a']]));
    expect(link).toHaveBeenCalledTimes(2);
  });

  it('hands out links with nearly a whole window left, even in the last millisecond', async () => {
    const start = 1000 * WINDOW_MS;
    let signedAt = start;
    const links = new Map<number, string>();
    const link = async (_key: string, window: number) => {
      if (!links.has(window)) links.set(window, String(signedAt + LINK_TTL_SEC * 1000));
      return links.get(window)!;
    };
    await linksFor(['a'], link, signedAt);
    signedAt = start + WINDOW_MS - 1;
    const stopsAt = Number((await linksFor(['a'], link, signedAt)).get('a'));
    expect(stopsAt - signedAt).toBeGreaterThanOrEqual(WINDOW_MS);
  });
});
