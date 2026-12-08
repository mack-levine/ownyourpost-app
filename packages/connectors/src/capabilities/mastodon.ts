import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/mastodon.md (checked 2026-12-02). Each Mastodon server sets its own limits; these are
// mastodon.social's, from GET /api/v2/instance as the docs show it. Another server may allow more.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: Mastodon states a pixel count (image_matrix_limit), not a ratio
  maxBytes: 16_777_216, // image_size_limit
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime', 'video/webm'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no ratio stated
  maxBytes: 103_809_024, // video_size_limit
  maxFps: 120, // video_frame_rate_limit
};

// 500 characters (max_characters). Mastodon counts each link as 23; counting the whole link is stricter.
const caption = { max: 500, unit: 'graphemes' } as const;

export const mastodon: PlatformCapabilities = {
  platform: 'mastodon',
  checkedAt: '2026-12-02',
  docUrl: 'https://docs.joinmastodon.org/methods/statuses/',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    // Up to 4 (max_media_attachments). Alt text is the media description, up to 1,500 (description_limit).
    { type: 'feed_image', media: { min: 1, max: 4, specs: [image] }, caption, altText: { max: 1500 }, link: 'in_caption', publishFlow: 'async_poll' },
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, altText: { max: 1500 }, link: 'in_caption', publishFlow: 'async_poll' },
  ],
  nativeScheduling: false,
  canReadBackPost: true,
  // "300 times within 5 minutes" per account. No 5-minute window exists here, so it is read as 300 per 15
  // minutes, the stricter reading. A post is one call plus a few per file, far inside either.
  quota: [{ scope: 'account', bucket: 'calls', limit: 300, window: 'per_15_min' }],
  requiresHumanConsentPerPost: false,
};
