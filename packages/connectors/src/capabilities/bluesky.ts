import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/bluesky.md (checked 2026-10-29; image size and alt rechecked 2026-10-30)

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/*'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no ratio limit stated
  maxBytes: 2_000_000, // embed/images lexicon 2026-10-30: "May be up to 2 MB, formerly limited to 1 MB"
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: aspectRatio required in the record, range not stated
  maxBytes: 300_000_000,
  maxDurationMs: 180_000, // unverified: news reports 10 min since Aug 2026; not in official docs
};

const caption = { max: 300, unit: 'graphemes', maxBytes: 3000 } as const;

export const bluesky: PlatformCapabilities = {
  platform: 'bluesky',
  checkedAt: '2026-10-30',
  docUrl: 'https://bsky.network/docs/about-bluesky-content/posts',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'feed_image', media: { min: 1, max: 4, specs: [image] }, caption, altText: { max: 2000 }, link: 'in_caption', publishFlow: 'single_call' }, // unverified: alt length not stated
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, link: 'in_caption', publishFlow: 'async_poll' },
  ],
  nativeScheduling: false,
  canReadBackPost: true,
  quota: [
    // Points: create 3, update 2, delete 1 (about 1,666 posts an hour).
    { scope: 'account', bucket: 'write_points', limit: 5000, window: 'per_hour' },
    { scope: 'account', bucket: 'write_points_daily', limit: 35_000, window: 'rolling_24h' }, // unverified: "per day" boundary not stated
    { scope: 'account', bucket: 'video_uploads', limit: 'api_reported', window: 'rolling_24h', readEndpoint: 'app.bsky.video.getUploadLimits' }, // unverified window
  ],
  requiresHumanConsentPerPost: false,
};
