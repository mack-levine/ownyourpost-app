import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { topLevelAtoms } from './mp4';
import { probe, type ProbeResult } from './probe';
import { buildFfmpegArgs, buildFilter, fitWithin, runRender, validateSource, videoKbps, type Fit } from './render';
import { SPECS, type RenditionSpec } from './specs';
import { makeImage, makeVideo, streams, tempDir } from './test-fixtures';

let dir: string;
const probes: Record<string, ProbeResult> = {};
const spec = (k: string): RenditionSpec => {
  const s = SPECS[k];
  if (!s) throw new Error(k);
  return s;
};

beforeAll(async () => {
  dir = await tempDir();
  await Promise.all([
    makeVideo(join(dir, 'sine.mp4')),
    makeVideo(join(dir, 'silent.mp4'), { audio: false }),
    makeImage(join(dir, 'still.png')),
  ]);
  for (const f of ['sine.mp4', 'silent.mp4', 'still.png']) {
    const r = await probe(join(dir, f));
    if (!r.ok) throw new Error(r.error.message);
    probes[f] = r.probe;
  }
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

const render = async (src: string, specKey: string, fit: Fit) => {
  const output = join(dir, `${src}.${specKey}.${fit}.${spec(specKey).ext}`);
  const r = await runRender(spec(specKey), probes[src]!, fit, { input: join(dir, src), output }, { preset: 'veryfast' });
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message} ${r.error.stderrTail ?? ''}`);
  return r.path;
};

async function expectPlatformMp4(path: string, w: number, h: number) {
  const s = await streams(path);
  expect(s.video).toMatchObject({ codec_name: 'h264', profile: 'High', width: w, height: h, pix_fmt: 'yuv420p' });
  expect(s.audio).toMatchObject({ codec_name: 'aac' });
  expect(Math.abs(s.durationMs - 3000)).toBeLessThanOrEqual(100);
  const types = (await topLevelAtoms(path)).map((a) => a.type);
  expect(types.indexOf('moov')).toBeGreaterThanOrEqual(0);
  expect(types.indexOf('moov')).toBeLessThan(types.indexOf('mdat'));
}

describe('runRender video', () => {
  it('tiktok 9:16 blur_pad', async () => {
    await expectPlatformMp4(await render('sine.mp4', 'tiktok.video.9x16', 'blur_pad'), 1080, 1920);
  });

  it('tiktok 9:16 smart_crop', async () => {
    await expectPlatformMp4(await render('sine.mp4', 'tiktok.video.9x16', 'smart_crop'), 1080, 1920);
  });

  it('adds a silent audio track when the source has none', async () => {
    await expectPlatformMp4(await render('silent.mp4', 'tiktok.video.9x16', 'smart_crop'), 1080, 1920);
  });

  it('keeps source aspect inside the box for "within" specs', async () => {
    const s = await streams(await render('silent.mp4', 'x.video', 'blur_pad'));
    expect(s.video).toMatchObject({ width: 1280, height: 720 });
  });
});

describe('runRender image', () => {
  it('renders a 4:5 JPEG', async () => {
    const out = await render('still.png', 'instagram.feed.4x5', 'blur_pad');
    const head = (await readFile(out)).subarray(0, 3);
    expect([...head]).toEqual([0xff, 0xd8, 0xff]);
    expect((await streams(out)).video).toMatchObject({ codec_name: 'mjpeg', width: 1080, height: 1350 });
  });

  it('fails with a typed error when the spec kind does not match', async () => {
    const r = await runRender(spec('instagram.feed.4x5'), probes['sine.mp4']!, 'none', { input: join(dir, 'sine.mp4'), output: join(dir, 'x.jpg') });
    expect(!r.ok && r.error.code).toBe('source_mismatch');
  });

  it('fails with a typed error when ffmpeg fails', async () => {
    const r = await runRender(spec('tiktok.video.9x16'), probes['sine.mp4']!, 'none', { input: join(dir, 'missing.mp4'), output: join(dir, 'y.mp4') });
    expect(!r.ok && r.error.code).toBe('ffmpeg_failed');
  });
});

describe('args and checks', () => {
  const base: ProbeResult = { width: 1920, height: 1080, rotation: 0, displayWidth: 1920, displayHeight: 1080, durationMs: 10_000, videoCodec: 'h264', audioCodec: 'aac', fps: 120, bitrate: 1e7, formatName: 'mov,mp4', isImage: false };

  it('builds an args array with faststart, High profile and an fps cap', () => {
    const args = buildFfmpegArgs(spec('instagram.reel.9x16'), base, 'blur_pad', { input: 'in.mp4', output: 'out.mp4' });
    expect(args).toEqual(expect.arrayContaining(['+faststart', 'high', 'yuv420p', 'aac', '128k']));
    expect(args.join(' ')).toContain(',fps=60,');
    expect(args).not.toContain('anullsrc=channel_layout=stereo:sample_rate=48000');
    const silent = buildFfmpegArgs(spec('instagram.reel.9x16'), { ...base, audioCodec: null }, 'none', { input: 'in.mp4', output: 'out.mp4' });
    expect(silent).toContain('anullsrc=channel_layout=stereo:sample_rate=48000');
  });

  it('uses rotation-corrected dimensions', () => {
    const rotated = { ...base, width: 1920, height: 1080, rotation: 90, displayWidth: 1080, displayHeight: 1920 };
    expect(buildFilter(spec('tiktok.video.9x16'), rotated, 'smart_crop')).toContain('scale=1080:1920');
  });

  it('keeps bitrate inside the byte budget', () => {
    const long = { ...base, durationMs: 15 * 60_000 }; // 15 min into 300 MB
    const kbps = videoKbps(spec('instagram.reel.9x16'), long);
    expect(((kbps + 128) * 1000 * 15 * 60) / 8).toBeLessThan(300 * 1024 * 1024);
  });

  it('rejects sources outside duration limits', () => {
    expect(validateSource(spec('facebook.reel.9x16'), { ...base, durationMs: 120_000 })?.code).toBe('source_too_long');
    expect(validateSource(spec('instagram.reel.9x16'), { ...base, durationMs: 2_000 })?.code).toBe('source_too_short');
    expect(validateSource(spec('tiktok.video.9x16'), base)).toBeNull();
  });

  it('fitWithin keeps even dimensions and never upscales by default', () => {
    expect(fitWithin(1920, 1080, 1280, 1280)).toEqual({ w: 1280, h: 720 });
    expect(fitWithin(640, 360, 1280, 1280)).toEqual({ w: 640, h: 360 });
    expect(fitWithin(1001, 777, 1080, 1920, true)).toEqual({ w: 1080, h: 838 });
  });
});
