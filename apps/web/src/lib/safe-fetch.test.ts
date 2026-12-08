import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { safePost, SendCancelled } from './safe-fetch';

// Only the parts that never open a connection: these run without a network.
describe('safePost', () => {
  const opts = (beforeSend?: () => Promise<boolean>) => ({
    body: '{}', headers: {}, maxBytes: 1024, deadline: Date.now() + 2_000, ...(beforeSend ? { beforeSend } : {}),
  });

  it('refuses http and private addresses before asking anything', async () => {
    let asked = false;
    const ask = async () => { asked = true; return true; };
    await expect(safePost(new URL('http://93.184.215.14/'), opts(ask))).rejects.toThrow('https');
    await expect(safePost(new URL('https://10.0.0.5/'), opts(ask))).rejects.toThrow('public');
    expect(asked).toBe(false);
  });

  it('sends nothing when beforeSend says no or fails', async () => {
    await expect(safePost(new URL('https://93.184.215.14/'), opts(async () => false))).rejects.toBeInstanceOf(SendCancelled);
    await expect(safePost(new URL('https://93.184.215.14/'), opts(async () => { throw new Error('db down'); }))).rejects.toBeInstanceOf(SendCancelled);
  });
});
