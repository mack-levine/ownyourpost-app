// Test-only helpers: generate media with ffmpeg lavfi into a temp dir (never the repo).
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, ffmpegBin, ffprobeBin } from './exec';

export const tempDir = (prefix = 'media-test-') => mkdtemp(join(tmpdir(), prefix));

async function ff(args: string[]) {
  const r = await execFile(ffmpegBin(), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.spawnError?.message ?? r.stderr}`);
}

export async function makeVideo(path: string, o: { w?: number; h?: number; seconds?: number; fps?: number; audio?: boolean } = {}) {
  const { w = 1920, h = 1080, seconds = 3, fps = 30, audio = true } = o;
  await ff([
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${fps}:duration=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    ...(audio ? ['-c:a', 'aac', '-shortest'] : []),
    path,
  ]);
  return path;
}

export async function makeImage(path: string, w = 640, h = 480) {
  await ff(['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=1:duration=1`, '-frames:v', '1', '-update', '1', path]);
  return path;
}

/** Stream-level facts for assertions. */
export async function streams(path: string) {
  const r = await execFile(ffprobeBin(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path]);
  const j = JSON.parse(r.stdout) as {
    streams: { codec_type: string; codec_name: string; profile?: string; width?: number; height?: number; pix_fmt?: string }[];
    format: { duration?: string };
  };
  return {
    video: j.streams.find((s) => s.codec_type === 'video'),
    audio: j.streams.find((s) => s.codec_type === 'audio'),
    durationMs: Math.round(Number(j.format.duration) * 1000),
  };
}
