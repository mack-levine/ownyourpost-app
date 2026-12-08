import { execError, execFile, ffprobeBin, type Result } from './exec';

export interface ProbeResult {
  /** Coded (stored) dimensions. */
  width: number;
  height: number;
  /** Clockwise display rotation in degrees (0, 90, 180, 270). */
  rotation: number;
  /** Dimensions after applying rotation, as viewers see them. ffmpeg autorotates, so filters use these. */
  displayWidth: number;
  displayHeight: number;
  durationMs: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  fps: number | null;
  /** Container bitrate in bits per second. */
  bitrate: number | null;
  formatName: string;
  /** True for still images (single frame, image codec). */
  isImage: boolean;
}

interface RawStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  nb_frames?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number | string }[];
  disposition?: { attached_pic?: number };
}

interface RawProbe {
  streams?: RawStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

const IMAGE_CODECS = new Set(['mjpeg', 'png', 'webp', 'gif', 'hevc_image', 'heic', 'bmp', 'tiff', 'jpegxl', 'av1_image']);
const IMAGE_FORMATS = /(^|,)(image2|png_pipe|jpeg_pipe|webp_pipe|gif|gif_pipe|heif|bmp_pipe|tiff_pipe)(,|$)/;

const num = (s: string | undefined): number | null => {
  if (s === undefined || s === 'N/A' || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const rate = (s: string | undefined): number | null => {
  if (!s) return null;
  const [a, b] = s.split('/').map(Number);
  if (a === undefined || !b || !Number.isFinite(a) || a <= 0) return null;
  return Math.round((a / b) * 1000) / 1000;
};

/** Normalizes any rotation value to 0/90/180/270 clockwise. */
const normRotation = (deg: number) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;

export function parseProbe(raw: RawProbe): ProbeResult | null {
  const streams = raw.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic) ?? streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v?.width || !v.height) return null;
  // Display matrix rotation is counter-clockwise in ffprobe's side data; the legacy `rotate` tag is clockwise.
  const sideRot = v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation;
  const rotation = sideRot !== undefined ? normRotation(-Number(sideRot)) : normRotation(num(v.tags?.rotate) ?? 0);
  const swap = rotation === 90 || rotation === 270;
  const formatName = raw.format?.format_name ?? '';
  const codec = v.codec_name ?? null;
  const frames = num(v.nb_frames);
  const isImage = IMAGE_FORMATS.test(formatName) || (codec !== null && IMAGE_CODECS.has(codec) && !a && (frames === null || frames <= 1));
  const dur = num(raw.format?.duration) ?? num(v.duration);
  return {
    width: v.width,
    height: v.height,
    rotation,
    displayWidth: swap ? v.height : v.width,
    displayHeight: swap ? v.width : v.height,
    durationMs: isImage || dur === null ? null : Math.round(dur * 1000),
    videoCodec: codec,
    audioCodec: a?.codec_name ?? null,
    fps: isImage ? null : rate(v.avg_frame_rate) ?? rate(v.r_frame_rate),
    bitrate: num(raw.format?.bit_rate),
    formatName,
    isImage,
  };
}

export async function probe(path: string): Promise<Result<{ probe: ProbeResult }>> {
  const r = await execFile(
    ffprobeBin(),
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
    { timeoutMs: 60_000 },
  );
  if (r.code !== 0) return { ok: false, error: execError(r, 'ffprobe') };
  let raw: RawProbe;
  try {
    raw = JSON.parse(r.stdout) as RawProbe;
  } catch {
    return { ok: false, error: { code: 'bad_probe', message: 'ffprobe returned invalid JSON' } };
  }
  const p = parseProbe(raw);
  return p ? { ok: true, probe: p } : { ok: false, error: { code: 'bad_probe', message: 'no video or image stream found' } };
}
