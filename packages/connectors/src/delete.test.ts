import { describe, expect, it } from 'vitest';
import { canDeleteOnPlatform, deleteOrder } from './delete';

describe('delete from the platform', () => {
  it('offers the API delete only where it works', () => {
    expect(canDeleteOnPlatform('bluesky', 'at://did:plc:x/app.bsky.feed.post/3k')).toBe(true);
    expect(canDeleteOnPlatform('threads', '123')).toBe(false);
    expect(canDeleteOnPlatform('instagram', '123')).toBe(false);
    expect(canDeleteOnPlatform('x', null)).toBe(false);
    expect(canDeleteOnPlatform('facebook_page', '111_222')).toBe(true);
    expect(canDeleteOnPlatform('facebook_page', '333')).toBe(false); // a Reel
    expect(canDeleteOnPlatform('slack', 'C0123:1764687600.000001')).toBe(true);
    expect(canDeleteOnPlatform('slack', 'file:F01')).toBe(false);
    expect(canDeleteOnPlatform('telegram', '-100:41', 1)).toBe(true);
    expect(canDeleteOnPlatform('telegram', '-100:41', 3)).toBe(false); // an album
  });

  it('deletes a thread last part first and the post itself last, once each', () => {
    expect(deleteOrder('a', undefined)).toEqual(['a']);
    expect(deleteOrder('a', [{ id: 'a' }, { id: 'b' }, { id: 'c' }, null, { id: '' }])).toEqual(['c', 'b', 'a']);
    expect(deleteOrder('a', [{ id: 'b' }, { id: 'b' }])).toEqual(['b', 'a']);
  });
});
