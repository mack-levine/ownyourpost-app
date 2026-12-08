import { describe, expect, it } from 'vitest';
import { cleanSettings, fadeStart, needsLoop } from './audio-mix';

describe('cleanSettings', () => {
  it('keeps volumes between 0 and 1', () => {
    expect(cleanSettings({ originalVolume: 1.4, musicVolume: -1, musicStartSec: 0 }, 30)).toMatchObject({ originalVolume: 1, musicVolume: 0 });
    expect(cleanSettings({ originalVolume: Number.NaN, musicVolume: 0.8, musicStartSec: 0 }, 30).originalVolume).toBe(0);
  });
  it('keeps the start inside the track', () => {
    expect(cleanSettings({ originalVolume: 1, musicVolume: 1, musicStartSec: 99 }, 30).musicStartSec).toBe(29.5);
    expect(cleanSettings({ originalVolume: 1, musicVolume: 1, musicStartSec: -3 }, 30).musicStartSec).toBe(0);
    expect(cleanSettings({ originalVolume: 1, musicVolume: 1, musicStartSec: 12 }, null).musicStartSec).toBe(0);
  });
});

describe('needsLoop', () => {
  it('repeats a track that runs out before the video ends', () => {
    expect(needsLoop(15, 32, 0)).toBe(false);
    expect(needsLoop(15, 32, 20)).toBe(true);
    expect(needsLoop(60, 32, 0)).toBe(true);
  });
});

describe('fadeStart', () => {
  it('fades over the last second and a half, or the second half of a short clip', () => {
    expect(fadeStart(15)).toBe(13.5);
    expect(fadeStart(2)).toBe(1);
  });
});
