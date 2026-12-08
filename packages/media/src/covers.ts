import { join } from 'node:path';
import { execError, execFile, ffmpegBin, type Result } from './exec';
import type { ProbeResult } from './probe';
import { fitWithin } from './render';

export const COVER_POINTS = [0.1, 0.5, 0.9] as const;

export interface CoverCandidate {
  /** Fraction of the duration, e.g. 0.1. */
  point: number;
  atMs: number;
  path: string;
}

/** Extracts JPEG cover candidates at 10%, 50% and 90% of the duration (long side capped at 1920). */
export async function extractCovers(
  input: string, probe: ProbeResult, outDir: string, opts: { timeoutMs?: number } = {},
): Promise<Result<{ covers: CoverCandidate[] }>> {
  const d = probe.durationMs;
  if (probe.isImage || !d) return { ok: false, error: { code: 'source_mismatch', message: 'covers need a video with a known duration' } };
  const { w, h } = fitWithin(probe.displayWidth, probe.displayHeight, 1920, 1920);
  const covers = COVER_POINTS.map((point) => ({
    point,
    atMs: Math.round(d * point),
    path: join(outDir, `cover-${Math.round(point * 100)}.jpg`),
  }));
  const runs = await Promise.all(covers.map((c) => execFile(ffmpegBin(), [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
    '-ss', (c.atMs / 1000).toFixed(3), '-i', input,
    '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=lanczos,setsar=1,format=yuvj420p`,
    '-c:v', 'mjpeg', '-q:v', '3', '-map_metadata', '-1', '-f', 'image2', '-update', '1', c.path,
  ], { timeoutMs: opts.timeoutMs ?? 120_000 })));
  const bad = runs.find((r) => r.code !== 0);
  return bad ? { ok: false, error: execError(bad, 'ffmpeg') } : { ok: true, covers };
}
