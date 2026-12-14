import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/youtube.md (checked 2026-10-29, re-read 2026-12-14)

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/*', 'application/octet-stream'],
  videoCodec: ['h264'], // recommended, not required
  audioCodec: ['aac', 'opus'],
  aspectRatios: { min: 0.1, max: 10, preferred: 16 / 9 }, // unverified: 16:9 standard, vertical and square accepted
  maxBytes: 256_000_000_000,
  maxDurationMs: 900_000, // 15 min for channels that are not phone-verified; verified channels go longer
  maxFps: 60,
};

const short: MediaSpec = {
  ...video,
  aspectRatios: { min: 0.1, max: 1, preferred: 9 / 16 }, // square or vertical
  maxDurationMs: 180_000,
};

// Own Your Post sends the caption's first line as the title, cut to 100, so a separate title is optional.
const title = { max: 100, required: false };
const description = { max: 5000, unit: 'bytes_utf8' } as const;

export const youtube: PlatformCapabilities = {
  platform: 'youtube',
  checkedAt: '2026-12-14',
  docUrl: 'https://developers.google.com/youtube/v3/docs/videos/insert',
  postTypes: [
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption: description, title, coverFrame: true, link: 'in_caption', publishFlow: 'chunked_upload' },
    { type: 'reel_short', media: { min: 1, max: 1, specs: [short] }, caption: description, title, link: 'in_caption', publishFlow: 'chunked_upload' },
  ],
  nativeScheduling: true, // status.publishAt; not used in v1
  canReadBackPost: true,
  quota: [
    // Shared across every customer of the app until the quota audit passes.
    { scope: 'app', bucket: 'videos.insert', limit: 100, window: 'calendar_day_pt' },
    { scope: 'app', bucket: 'units', limit: 10_000, window: 'calendar_day_pt' },
    // Per-channel uploadLimitExceeded cap exists but its size is not published.
  ],
  requiresHumanConsentPerPost: true,
  // Chosen by the person who approves each upload. Left out, YouTube would make the video public.
  requiredChoices: ['privacyStatus', 'madeForKids'],
  disclosureField: 'status.containsSyntheticMedia',
  reviewGate: {
    name: 'YouTube API compliance audit and Google OAuth verification',
    beforeApproval: 'Default quota of 100 uploads a day shared by all customers; refresh tokens expire after 7 days while the consent screen is in Testing.',
  },
};
