import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseProbe, probe } from './probe';
import { makeImage, makeVideo, tempDir } from './test-fixtures';

let dir: string;
beforeAll(async () => {
  dir = await tempDir();
  await Promise.all([
    makeVideo(join(dir, 'sine.mp4')),
    makeVideo(join(dir, 'silent.mp4'), { audio: false }),
    makeImage(join(dir, 'still.png')),
  ]);
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('probe', () => {
  it('reads a video with audio', async () => {
    const r = await probe(join(dir, 'sine.mp4'));
    if (!r.ok) throw new Error(r.error.message);
    expect(r.probe).toMatchObject({ width: 1920, height: 1080, displayWidth: 1920, displayHeight: 1080, rotation: 0, videoCodec: 'h264', audioCodec: 'aac', fps: 30, isImage: false });
    expect(Math.abs((r.probe.durationMs ?? 0) - 3000)).toBeLessThanOrEqual(100);
    expect(r.probe.bitrate).toBeGreaterThan(0);
  });

  it('reports no audio codec for a silent video', async () => {
    const r = await probe(join(dir, 'silent.mp4'));
    expect(r.ok && r.probe.audioCodec).toBeNull();
  });

  it('flags a still image', async () => {
    const r = await probe(join(dir, 'still.png'));
    expect(r.ok && r.probe).toMatchObject({ isImage: true, width: 640, height: 480, durationMs: null, fps: null });
  });

  it('returns a typed error for a missing file', async () => {
    const r = await probe(join(dir, 'nope.mp4'));
    expect(!r.ok && r.error.code).toBe('ffprobe_failed');
  });

  it('swaps display dimensions for rotated video', () => {
    const v = { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30000/1001' };
    const side = parseProbe({ streams: [{ ...v, side_data_list: [{ rotation: -90 }] }], format: { format_name: 'mov,mp4', duration: '2.5' } });
    expect(side).toMatchObject({ rotation: 90, displayWidth: 1080, displayHeight: 1920, fps: 29.97, durationMs: 2500 });
    const tag = parseProbe({ streams: [{ ...v, tags: { rotate: '270' } }], format: { format_name: 'mov,mp4', duration: '1' } });
    expect(tag).toMatchObject({ rotation: 270, displayWidth: 1080, displayHeight: 1920 });
    const flip = parseProbe({ streams: [{ ...v, side_data_list: [{ rotation: 180 }] }], format: { format_name: 'mov,mp4' } });
    expect(flip).toMatchObject({ rotation: 180, displayWidth: 1920, displayHeight: 1080 });
  });
});
