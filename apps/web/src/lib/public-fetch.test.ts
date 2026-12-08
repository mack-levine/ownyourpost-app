import { describe, expect, it, vi } from 'vitest';
import { publicFetch } from './public-fetch';

vi.mock('server-only', () => ({}));

// Only refusals are tested here: they happen before any connection, so nothing leaves this machine.
describe('fetching a server the owner named', () => {
  it('refuses anything but https to a public address', async () => {
    for (const url of [
      'http://mastodon.social/api/v1/apps',
      'https://127.0.0.1/api/v1/apps',
      'https://10.1.2.3/',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/',
      'https://user:pass@mastodon.social/',
    ]) {
      await expect(publicFetch(url)).rejects.toThrow(/public internet/);
    }
  });

  it('refuses a name that only leads to this machine', async () => {
    await expect(publicFetch('https://localhost/')).rejects.toThrow(/public internet/);
  });
});
