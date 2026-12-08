// Rendition specs. Sources: docs/platforms/<platform>.md "Media specs" (read 2026-10-30).
// `// unverified` marks a value the doc does not state; it is our choice until checked against current docs.

export type MediaKind = 'video' | 'image';

export interface RenditionSpec {
  key: string;
  kind: MediaKind;
  /**
   * 'exact': output is exactly width x height (fit decides blur pad, crop or letterbox-free scale).
   * 'within': platform takes any aspect; source aspect is kept and scaled down to fit width x height.
   */
  box: 'exact' | 'within';
  width: number;
  height: number;
  maxBytes: number;
  minDurationMs?: number;
  maxDurationMs?: number;
  fpsCap?: number;
  /** Target video bitrate (kbps); lowered automatically when the file would exceed maxBytes. */
  videoKbps?: number;
  /** Target used instead of videoKbps when output fps is above 30. */
  videoKbpsHighFps?: number;
  /** Peak (VBV maxrate) video bitrate in kbps. */
  maxVideoKbps?: number;
  audioKbps?: number;
  ext: 'mp4' | 'jpg';
}

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;
const MIN = 60_000;

const video = (s: Omit<RenditionSpec, 'kind' | 'ext' | 'audioKbps'> & { audioKbps?: number }): RenditionSpec =>
  ({ kind: 'video', ext: 'mp4', audioKbps: 128, ...s });
const image = (s: Omit<RenditionSpec, 'kind' | 'ext'>): RenditionSpec => ({ kind: 'image', ext: 'jpg', ...s });

const list: RenditionSpec[] = [
  // ---- Video ----
  video({
    key: 'tiktok.video.9x16', box: 'exact', width: 1080, height: 1920, // aspect not stated by TikTok; 9:16 is our choice // unverified
    maxBytes: 4 * GB, maxDurationMs: 10 * MIN, // API max; per-creator cap from max_video_post_duration_sec is checked at publish
    fpsCap: 60,
    videoKbps: 8_000, videoKbpsHighFps: 12_000, maxVideoKbps: 16_000, // unverified (TikTok states no bitrate)
  }),
  video({
    key: 'instagram.reel.9x16', box: 'exact', width: 1080, height: 1920,
    maxBytes: 300 * MB, minDurationMs: 3_000, maxDurationMs: 15 * MIN, fpsCap: 60,
    videoKbps: 8_000, videoKbpsHighFps: 12_000, // unverified (doc gives only the 25 Mbps ceiling)
    maxVideoKbps: 25_000,
  }),
  video({
    key: 'youtube.short.9x16', box: 'exact', width: 1080, height: 1920,
    maxBytes: 256 * GB, maxDurationMs: 3 * MIN, fpsCap: 60,
    videoKbps: 8_000, videoKbpsHighFps: 12_000, // 1080p SDR recommendation
    maxVideoKbps: 16_000, // unverified
  }),
  video({
    key: 'facebook.reel.9x16', box: 'exact', width: 1080, height: 1920,
    maxBytes: 1 * GB, // unverified (Meta states no Reel file size)
    minDurationMs: 3_000, maxDurationMs: 90_000, fpsCap: 60,
    videoKbps: 8_000, videoKbpsHighFps: 12_000, maxVideoKbps: 16_000, // unverified
  }),
  video({
    key: 'pinterest.video.9x16', box: 'exact', width: 1080, height: 1920,
    maxBytes: 2 * GB, minDurationMs: 4_000, maxDurationMs: 15 * MIN,
    fpsCap: 60, // unverified
    videoKbps: 8_000, maxVideoKbps: 16_000, // unverified
  }),
  video({
    key: 'bluesky.video', box: 'within', width: 1920, height: 1920, // unverified (no resolution in docs)
    maxBytes: 300_000_000,
    maxDurationMs: 10 * MIN, // unverified (news report, not official docs)
    fpsCap: 60, // unverified
    videoKbps: 6_000, maxVideoKbps: 10_000, // unverified
  }),
  video({
    key: 'threads.video', box: 'within', width: 1920, height: 1920, // unverified
    maxBytes: 1 * GB, maxDurationMs: 5 * MIN, fpsCap: 60,
    videoKbps: 8_000, maxVideoKbps: 16_000, // unverified
  }),
  video({
    key: 'linkedin.video', box: 'within', width: 1920, height: 1920, // unverified (organic resolution not stated)
    maxBytes: 500 * MB, minDurationMs: 3_000, maxDurationMs: 30 * MIN,
    fpsCap: 60, // unverified
    videoKbps: 8_000, maxVideoKbps: 16_000, // unverified
  }),
  video({
    // X lists 32x32 to 1280x1024 yet recommends 720x1280 vertical; 1280 on both sides is our reading. // unverified
    key: 'x.video', box: 'within', width: 1280, height: 1280,
    maxBytes: 8 * GB, minDurationMs: 500, maxDurationMs: 20 * MIN, fpsCap: 60,
    videoKbps: 5_000, // recommended floor
    maxVideoKbps: 10_000, // unverified
  }),
  // ---- Image ----
  image({ key: 'instagram.feed.4x5', box: 'exact', width: 1080, height: 1350, maxBytes: 8 * MB }),
  image({ key: 'instagram.story.9x16', box: 'exact', width: 1080, height: 1920, maxBytes: 8 * MB }),
  image({ key: 'tiktok.photo.9x16', box: 'exact', width: 1080, height: 1920, maxBytes: 20 * MB }), // aspect not stated // unverified
  image({ key: 'facebook.photo', box: 'within', width: 2048, height: 2048, maxBytes: 10 * MB }), // size box unverified
  image({ key: 'facebook.story.9x16', box: 'exact', width: 1080, height: 1920, maxBytes: 10 * MB }), // size box unverified
  image({ key: 'pinterest.pin.2x3', box: 'exact', width: 1000, height: 1500, maxBytes: 20 * MB }),
  image({ key: 'threads.image', box: 'within', width: 1440, height: 2560, maxBytes: 8 * MB }), // height bound unverified
  image({ key: 'bluesky.image', box: 'within', width: 2000, height: 2000, maxBytes: 2_000_000 }), // size box unverified; Lexicon blob max
  image({ key: 'linkedin.image', box: 'within', width: 2048, height: 2048, maxBytes: 10 * MB }), // size box and bytes unverified; pixel cap 36,152,320
  image({ key: 'x.image', box: 'within', width: 2048, height: 2048, maxBytes: 5 * MB }), // size box unverified
];

export const SPECS: Readonly<Record<string, RenditionSpec>> = Object.freeze(Object.fromEntries(list.map((s) => [s.key, s])));
export const SPEC_KEYS = list.map((s) => s.key);

export const getSpec = (key: string): RenditionSpec | undefined => SPECS[key];
