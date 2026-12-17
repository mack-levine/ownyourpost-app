import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/x.md (checked 2026-10-29)

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no image ratio stated
  maxBytes: 5_000_000, // animated GIF allows 15 MB; 5 MB applies to everything here
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4'], // unverified: container not named; H.264 + AAC-LC in MP4 is the recommended form
  videoCodec: ['h264'],
  audioCodec: ['aac'],
  aspectRatios: { min: 1 / 3, max: 3 },
  // X's API page says 32x32 to 1280x1024, but the same page recommends 720x1280 for vertical video, and
  // 1080x1920 vertical uploads through the API are reported to post fine. 1920 on each side, within 1:3 to 3:1,
  // is our reading; X still has the last word and reports a refused size when the upload is processed.
  minWidth: 32,
  maxWidth: 1920,
  minHeight: 32,
  maxHeight: 1920,
  maxBytes: 8_000_000_000, // default users; Premium gets 16 GB
  minDurationMs: 500,
  maxDurationMs: 1_200_000, // default users; Premium gets 125 min
  maxFps: 60,
};

const caption = { max: 280, unit: 'x_weighted' } as const;

export const x: PlatformCapabilities = {
  platform: 'x',
  checkedAt: '2026-10-29',
  docUrl: 'https://docs.x.com/x-api/posts/create-post',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'feed_image', media: { min: 1, max: 4, specs: [image] }, caption, altText: { max: 1000 }, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, link: 'in_caption', publishFlow: 'chunked_upload' },
  ],
  nativeScheduling: false,
  canReadBackPost: false, // each read is billed; X's answer to the post call, with the post's id, is the proof
  quota: [
    { scope: 'account', bucket: 'posts', limit: 100, window: 'per_15_min', readEndpoint: 'x-rate-limit-remaining header' },
    { scope: 'app', bucket: 'posts', limit: 10_000, window: 'rolling_24h', readEndpoint: 'x-rate-limit-remaining header' },
    { scope: 'account', bucket: 'media_upload', limit: 1875, window: 'per_15_min', readEndpoint: 'x-rate-limit-remaining header' },
  ],
  requiresHumanConsentPerPost: false,
  disclosureField: 'made_with_ai',
};
