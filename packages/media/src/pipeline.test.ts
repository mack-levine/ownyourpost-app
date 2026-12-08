import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defaultRunner, processAsset } from './pipeline';
import { getToFile, LocalObjectStore, originalKey } from './storage';
import { makeVideo, streams, tempDir } from './test-fixtures';

let dir: string;
let store: LocalObjectStore;
const ws = 'ws1';
const asset = 'asset1';
const key = originalKey(ws, asset, 'clip.mp4');

beforeAll(async () => {
  dir = await tempDir();
  store = new LocalObjectStore(join(dir, 'store'));
  await makeVideo(join(dir, 'clip.mp4'), { w: 640, h: 360 });
  await store.put(key, await readFile(join(dir, 'clip.mp4')), { contentType: 'video/mp4' });
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

it('probes, renders, uploads renditions and covers', async () => {
  const r = await processAsset({
    store, assetId: asset, workspaceId: ws, originalKey: key, fit: 'blur_pad',
    specKeys: ['tiktok.video.9x16', 'x.video', 'instagram.feed.4x5', 'nope.spec'],
    renderOptions: { preset: 'ultrafast' },
  });
  expect(r.error).toBeNull();
  expect(r.probe).toMatchObject({ width: 640, height: 360, videoCodec: 'h264' });
  expect(r.renditions).toEqual([
    { asset_id: asset, spec_key: 'tiktok.video.9x16', r2_key: `ws/${ws}/renditions/${asset}/tiktok.video.9x16.mp4`, status: 'ready', fit: 'blur_pad', error: null },
    { asset_id: asset, spec_key: 'x.video', r2_key: `ws/${ws}/renditions/${asset}/x.video.mp4`, status: 'ready', fit: 'blur_pad', error: null },
    expect.objectContaining({ spec_key: 'instagram.feed.4x5', r2_key: null, status: 'failed', error: expect.stringMatching(/^source_mismatch/) }),
    expect.objectContaining({ spec_key: 'nope.spec', status: 'failed', error: 'unknown_spec: nope.spec' }),
  ]);
  const tiktok = join(dir, 'check', 'tiktok.mp4');
  await getToFile(store, r.renditions[0]!.r2_key!, tiktok);
  expect((await streams(tiktok)).video).toMatchObject({ width: 1080, height: 1920 });
  expect(await store.head(r.renditions[0]!.r2_key!)).toMatchObject({ contentType: 'video/mp4' });

  expect(r.thumbnails.map((t) => t.key)).toEqual([10, 50, 90].map((p) => `ws/${ws}/renditions/${asset}/cover-${p}.jpg`));
  for (const t of r.thumbnails) expect(await store.head(t.key)).toMatchObject({ contentType: 'image/jpeg' });
}, 60_000);

it('fails every rendition when the original is missing', async () => {
  const r = await processAsset({ store, assetId: asset, workspaceId: ws, originalKey: 'ws/ws1/originals/asset1/gone.mp4', fit: 'none', specKeys: ['x.video'] });
  expect(r.error?.code).toBe('storage_failed');
  expect(r.renditions).toEqual([expect.objectContaining({ status: 'failed', r2_key: null })]);
});

it('records a render failure from the runner without stopping other specs', async () => {
  let calls = 0;
  const r = await processAsset({
    store, assetId: asset, workspaceId: ws, originalKey: key, fit: 'smart_crop', specKeys: ['tiktok.video.9x16', 'youtube.short.9x16'],
    runner: {
      ...defaultRunner,
      render: async () => (++calls === 1 ? { ok: false, error: { code: 'ffmpeg_failed', message: 'boom' } } : { ok: false, error: { code: 'too_large', message: 'big' } }),
      covers: async () => ({ ok: false, error: { code: 'ffmpeg_failed', message: 'no covers' } }),
    },
  });
  expect(r.renditions.map((x) => [x.status, x.error])).toEqual([['failed', 'ffmpeg_failed: boom'], ['failed', 'too_large: big']]);
  expect(r.thumbnails).toEqual([]);
});
