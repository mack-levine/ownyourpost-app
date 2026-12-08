import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { extractCovers } from './covers';
import { probe } from './probe';
import { makeVideo, streams, tempDir } from './test-fixtures';

let dir: string;
beforeAll(async () => {
  dir = await tempDir();
  await makeVideo(join(dir, 'v.mp4'), { w: 640, h: 360 });
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

it('extracts three JPEG cover candidates at 10%, 50% and 90%', async () => {
  const p = await probe(join(dir, 'v.mp4'));
  if (!p.ok) throw new Error(p.error.message);
  const r = await extractCovers(join(dir, 'v.mp4'), p.probe, dir);
  if (!r.ok) throw new Error(r.error.message);
  expect(r.covers.map((c) => c.point)).toEqual([0.1, 0.5, 0.9]);
  r.covers.forEach((c, i) => expect(Math.abs(c.atMs - [300, 1500, 2700][i]!)).toBeLessThanOrEqual(30));
  for (const c of r.covers) {
    expect([...(await readFile(c.path)).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect((await streams(c.path)).video).toMatchObject({ codec_name: 'mjpeg', width: 640, height: 360 });
  }
});

it('refuses a still image', async () => {
  const r = await extractCovers('x.png', { width: 1, height: 1, rotation: 0, displayWidth: 1, displayHeight: 1, durationMs: null, videoCodec: 'png', audioCodec: null, fps: null, bitrate: null, formatName: 'png_pipe', isImage: true }, dir);
  expect(!r.ok && r.error.code).toBe('source_mismatch');
});
