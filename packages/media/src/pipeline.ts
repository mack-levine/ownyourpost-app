import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { extractCovers } from './covers';
import type { MediaError } from './exec';
import { probe as ffprobe, type ProbeResult } from './probe';
import { runRender, type Fit, type RenderOptions } from './render';
import { getSpec } from './specs';
import { coverKey, getToFile, putFile, renditionKey, type ObjectStore } from './storage';

/** Shaped like a media_renditions row (id and created_at come from the database). */
export interface RenditionRecord {
  asset_id: string;
  spec_key: string;
  r2_key: string | null;
  status: 'ready' | 'failed';
  fit: Fit;
  error: string | null;
}

/** Entry for media_assets.thumbnails. */
export interface Thumbnail { key: string; atMs: number }

export interface ProcessResult {
  probe: ProbeResult | null;
  renditions: RenditionRecord[];
  thumbnails: Thumbnail[];
  /** Set when the original could not be read or probed; every rendition is then failed. */
  error: MediaError | null;
}

/** The ffmpeg-facing steps, injectable so orchestration can be tested with stubs. */
export interface MediaRunner {
  probe: typeof ffprobe;
  render: typeof runRender;
  covers: typeof extractCovers;
}

export const defaultRunner: MediaRunner = { probe: ffprobe, render: runRender, covers: extractCovers };

export interface ProcessAssetInput {
  store: ObjectStore;
  assetId: string;
  workspaceId: string;
  originalKey: string;
  specKeys: string[];
  fit: Fit;
  runner?: MediaRunner;
  renderOptions?: RenderOptions;
  /** Scratch space; defaults to a fresh dir under os.tmpdir(), removed afterwards. */
  workDir?: string;
}

const errText = (e: MediaError) => `${e.code}: ${e.message}`;

export async function processAsset(input: ProcessAssetInput): Promise<ProcessResult> {
  const { store, assetId, workspaceId, fit } = input;
  const runner = input.runner ?? defaultRunner;
  const work = input.workDir ?? (await mkdtemp(join(tmpdir(), 'media-')));
  const failAll = (error: MediaError): ProcessResult => ({
    probe: null, thumbnails: [], error,
    renditions: input.specKeys.map((k) => ({ asset_id: assetId, spec_key: k, r2_key: null, status: 'failed', fit, error: errText(error) })),
  });
  try {
    const src = join(work, `original${extname(input.originalKey).toLowerCase()}`);
    try {
      await getToFile(store, input.originalKey, src);
    } catch (e) {
      return failAll({ code: 'storage_failed', message: `could not read original: ${(e as Error).message}` });
    }
    const p = await runner.probe(src);
    if (!p.ok) return failAll(p.error);

    const renditions: RenditionRecord[] = [];
    for (const specKey of input.specKeys) {
      const row = (r2_key: string | null, error: string | null): RenditionRecord =>
        ({ asset_id: assetId, spec_key: specKey, r2_key, status: error ? 'failed' : 'ready', fit, error });
      const spec = getSpec(specKey);
      if (!spec) {
        renditions.push(row(null, `unknown_spec: ${specKey}`));
        continue;
      }
      const out = join(work, `${specKey}.${spec.ext}`);
      const r = await runner.render(spec, p.probe, fit, { input: src, output: out }, input.renderOptions);
      if (!r.ok) {
        renditions.push(row(null, errText(r.error)));
        continue;
      }
      const key = renditionKey(workspaceId, assetId, specKey, spec.ext);
      try {
        await putFile(store, key, r.path, spec.kind === 'video' ? 'video/mp4' : 'image/jpeg');
        renditions.push(row(key, null));
      } catch (e) {
        renditions.push(row(null, `storage_failed: ${(e as Error).message}`));
      }
      await rm(out, { force: true });
    }

    const thumbnails: Thumbnail[] = [];
    if (!p.probe.isImage) {
      const c = await runner.covers(src, p.probe, work);
      // Cover failure does not fail the renditions; the asset simply has no candidates yet.
      if (c.ok) {
        for (const cv of c.covers) {
          const key = coverKey(workspaceId, assetId, cv.point * 100);
          await putFile(store, key, cv.path, 'image/jpeg');
          thumbnails.push({ key, atMs: cv.atMs });
        }
      }
    }
    return { probe: p.probe, renditions, thumbnails, error: null };
  } finally {
    if (!input.workDir) await rm(work, { recursive: true, force: true });
  }
}
