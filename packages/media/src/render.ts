import { stat } from 'node:fs/promises';
import { execError, execFile, ffmpegBin, type MediaError, type Result } from './exec';
import { isFaststart } from './mp4';
import type { ProbeResult } from './probe';
import type { RenditionSpec } from './specs';

/**
 * blur_pad: source fitted inside the frame over a scaled, blurred copy of itself.
 * smart_crop: fill the frame and crop the overflow. Center crop for now; subject-aware crop comes later.
 * none: keep the source aspect and only scale down to fit the spec box (no pad, no crop).
 */
export type Fit = 'blur_pad' | 'smart_crop' | 'none';

export interface RenderOptions {
  /** x264 preset. 'medium' for production; tests use a faster one. Keep at 'veryfast' or slower so High profile features stay on. */
  preset?: string;
  /** mjpeg qscale (2 best .. 31 worst) for the first image attempt. */
  jpegQuality?: number;
  timeoutMs?: number;
}

export interface Size { w: number; h: number }

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const evenUp = (n: number) => Math.max(2, Math.ceil(n / 2) * 2);

/** Scales (sw, sh) to fit inside (maxW, maxH), keeping aspect. Never upscales unless asked. */
export function fitWithin(sw: number, sh: number, maxW: number, maxH: number, upscale = false): Size {
  const s = upscale ? Math.min(maxW / sw, maxH / sh) : Math.min(1, maxW / sw, maxH / sh);
  return { w: Math.min(even(sw * s), maxW), h: Math.min(even(sh * s), maxH) };
}

/** Scales (sw, sh) to cover (w, h), keeping aspect; the result is at least w x h. */
export function cover(sw: number, sh: number, w: number, h: number): Size {
  const s = Math.max(w / sw, h / sh);
  return { w: Math.max(evenUp(sw * s), w), h: Math.max(evenUp(sh * s), h) };
}

export function outputSize(spec: RenditionSpec, probe: ProbeResult, fit: Fit): Size {
  if (spec.box === 'within' || fit === 'none') return fitWithin(probe.displayWidth, probe.displayHeight, spec.width, spec.height);
  return { w: spec.width, h: spec.height };
}

export function outputFps(spec: RenditionSpec, probe: ProbeResult): number | null {
  if (probe.fps === null) return null;
  return spec.fpsCap && probe.fps > spec.fpsCap ? spec.fpsCap : probe.fps;
}

/** Builds the filtergraph; its output pad is [v]. */
export function buildFilter(spec: RenditionSpec, probe: ProbeResult, fit: Fit): string {
  const { displayWidth: sw, displayHeight: sh } = probe;
  const { w, h } = outputSize(spec, probe, fit);
  const fps = spec.kind === 'video' ? outputFps(spec, probe) : null;
  const tail = `${fps !== null && probe.fps !== null && fps < probe.fps ? `,fps=${fps}` : ''},format=${spec.kind === 'image' ? 'yuvj420p' : 'yuv420p'}[v]`;
  const exact = spec.box === 'exact' && fit !== 'none';
  if (!exact) return `[0:v:0]scale=${w}:${h}:flags=lanczos,setsar=1${tail}`;
  if (fit === 'smart_crop') {
    const c = cover(sw, sh, w, h);
    return `[0:v:0]scale=${c.w}:${c.h}:flags=lanczos,crop=${w}:${h},setsar=1${tail}`;
  }
  // blur_pad: blur a small copy (cheap), then scale it up behind the fitted foreground.
  const fg = fitWithin(sw, sh, w, h, true);
  const bw = even(w / 8);
  const bh = even(h / 8);
  const bc = cover(sw, sh, bw, bh);
  return [
    '[0:v:0]split=2[bg][fg]',
    `[bg]scale=${bc.w}:${bc.h},crop=${bw}:${bh},boxblur=luma_radius=6:luma_power=2,scale=${w}:${h},setsar=1[b]`,
    `[fg]scale=${fg.w}:${fg.h}:flags=lanczos,setsar=1[f]`,
    `[b][f]overlay=${Math.floor((w - fg.w) / 2)}:${Math.floor((h - fg.h) / 2)}${tail}`,
  ].join(';');
}

/** Video bitrate target (kbps): spec target, lowered so video + audio stays inside maxBytes. */
export function videoKbps(spec: RenditionSpec, probe: ProbeResult): number {
  const fps = outputFps(spec, probe) ?? 30;
  let kbps = (fps > 30 && spec.videoKbpsHighFps) || spec.videoKbps || 8_000;
  if (probe.durationMs) {
    const budget = Math.floor((spec.maxBytes * 8 * 0.92) / (probe.durationMs / 1000) / 1000) - (spec.audioKbps ?? 128);
    kbps = Math.min(kbps, budget);
  }
  return Math.max(kbps, 100);
}

export interface FfmpegIO { input: string; output: string }

const BASE = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];

export function buildFfmpegArgs(spec: RenditionSpec, probe: ProbeResult, fit: Fit, io: FfmpegIO, opts: RenderOptions = {}): string[] {
  const filter = buildFilter(spec, probe, fit);
  if (spec.kind === 'image') {
    return [
      ...BASE, '-i', io.input, '-filter_complex', filter, '-map', '[v]', '-frames:v', '1',
      '-c:v', 'mjpeg', '-q:v', String(opts.jpegQuality ?? 2), '-map_metadata', '-1', '-f', 'image2', '-update', '1', io.output,
    ];
  }
  const silent = probe.audioCodec === null;
  const secs = ((probe.durationMs ?? 0) / 1000).toFixed(3);
  const kbps = videoKbps(spec, probe);
  const maxKbps = Math.max(kbps, Math.min(spec.maxVideoKbps ?? kbps * 2, kbps * 2));
  const gop = Math.round((outputFps(spec, probe) ?? 30) * 2); // 2 s closed GOP (x264 default is closed)
  return [
    ...BASE, '-i', io.input,
    // Some platforms reject video with no audio track, so silent sources get a silent stereo track.
    ...(silent ? ['-f', 'lavfi', '-t', secs, '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000'] : []),
    '-filter_complex', filter, '-map', '[v]', '-map', silent ? '1:a:0' : '0:a:0',
    '-c:v', 'libx264', '-profile:v', 'high', '-preset', opts.preset ?? 'medium', '-pix_fmt', 'yuv420p',
    '-b:v', `${kbps}k`, '-maxrate', `${maxKbps}k`, '-bufsize', `${maxKbps * 2}k`, '-g', String(gop),
    '-c:a', 'aac', '-b:a', `${spec.audioKbps ?? 128}k`, '-ar', '48000', '-ac', '2',
    '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', io.output,
  ];
}

/** Checks the source against the spec before spending time on a render. */
export function validateSource(spec: RenditionSpec, probe: ProbeResult): MediaError | null {
  if ((spec.kind === 'video') === probe.isImage) {
    return { code: 'source_mismatch', message: `${spec.key} needs ${spec.kind === 'video' ? 'a video' : 'an image'} source` };
  }
  if (spec.kind === 'video') {
    const d = probe.durationMs;
    if (d === null) return { code: 'source_mismatch', message: 'video duration unknown' };
    if (spec.maxDurationMs && d > spec.maxDurationMs) {
      return { code: 'source_too_long', message: `${spec.key} allows ${spec.maxDurationMs / 1000} s; source is ${d / 1000} s` };
    }
    if (spec.minDurationMs && d < spec.minDurationMs) {
      return { code: 'source_too_short', message: `${spec.key} needs at least ${spec.minDurationMs / 1000} s; source is ${d / 1000} s` };
    }
  }
  return null;
}

const JPEG_LADDER = [2, 4, 7, 11, 16];

/** Renders one spec. Returns the output path and size, or a typed error. */
export async function runRender(
  spec: RenditionSpec, probe: ProbeResult, fit: Fit, io: FfmpegIO, opts: RenderOptions = {},
): Promise<Result<{ path: string; bytes: number }>> {
  const invalid = validateSource(spec, probe);
  if (invalid) return { ok: false, error: invalid };
  const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  const qualities = spec.kind === 'image' ? JPEG_LADDER.filter((q) => q >= (opts.jpegQuality ?? 2)) : [0];
  let bytes = 0;
  for (const q of qualities) {
    const r = await execFile(ffmpegBin(), buildFfmpegArgs(spec, probe, fit, io, { ...opts, jpegQuality: q }), { timeoutMs });
    if (r.code !== 0) return { ok: false, error: execError(r, 'ffmpeg') };
    bytes = (await stat(io.output)).size;
    if (bytes <= spec.maxBytes) break;
  }
  if (bytes > spec.maxBytes) return { ok: false, error: { code: 'too_large', message: `output is ${bytes} bytes; ${spec.key} allows ${spec.maxBytes}` } };
  if (spec.kind === 'video' && !(await isFaststart(io.output))) {
    return { ok: false, error: { code: 'not_faststart', message: 'moov atom is not before mdat' } };
  }
  return { ok: true, path: io.output, bytes };
}
