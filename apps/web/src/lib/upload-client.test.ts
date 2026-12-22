import { afterEach, describe, expect, it, vi } from 'vitest';
import { postJson } from './upload-client';

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('postJson', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('tries a 502 again with the same body, and returns the first success', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValueOnce(answer(502, { error: 'read' })).mockResolvedValueOnce(answer(200, { assetId: 'a1' }));
    vi.stubGlobal('fetch', fetch);
    const p = postJson<{ assetId: string }>('/complete', { ticket: 't' }, 3);
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ assetId: 'a1' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]![1].body).toBe(JSON.stringify({ ticket: 't' }));
  });

  it('gives up after the retries with the server’s words, and never retries other errors', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(async () => answer(502, { error: 'We could not read the file back to check it. Try again.' }));
    vi.stubGlobal('fetch', fetch);
    const p = postJson('/complete', {}, 2);
    const caught = p.catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await caught).toBe('We could not read the file back to check it. Try again.');
    expect(fetch).toHaveBeenCalledTimes(3);

    const once = vi.fn().mockImplementation(async () => answer(422, { error: 'wrong type' }));
    vi.stubGlobal('fetch', once);
    await expect(postJson('/complete', {}, 3)).rejects.toThrow('wrong type');
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('does not retry by default', async () => {
    const fetch = vi.fn().mockImplementation(async () => answer(502, {}));
    vi.stubGlobal('fetch', fetch);
    await expect(postJson('/x', {})).rejects.toThrow('Upload failed. Try again.');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
