import { getCapabilities, type Platform } from '@sentstamp/connectors';
import { describe, expect, it } from 'vitest';
import { videoPostType } from './video-post-type';

const of = (p: Platform, tall: boolean) => videoPostType(getCapabilities(p), tall);

describe('the post type a video is saved as', () => {
  it('a tall video is a Reel or Short where the platform has one, and a video elsewhere', () => {
    expect(of('instagram', true)).toBe('reel_short');
    expect(of('facebook_page', true)).toBe('reel_short');
    expect(of('youtube', true)).toBe('reel_short');
    expect(of('tiktok', true)).toBe('video');
    expect(of('x', true)).toBe('video');
  });

  it('a wide video is a regular video first', () => {
    expect(of('youtube', false)).toBe('video');
    expect(of('facebook_page', false)).toBe('video');
    expect(of('instagram', false)).toBe('reel_short'); // Instagram has no other video post
  });

  it('never a story, and every platform that takes a video gets a type', () => {
    for (const p of ['instagram', 'facebook_page', 'threads', 'tiktok', 'youtube', 'x', 'bluesky', 'linkedin', 'pinterest'] as Platform[]) {
      const t = of(p, true);
      expect(t).not.toBeNull();
      expect(t).not.toBe('story');
    }
  });
});
