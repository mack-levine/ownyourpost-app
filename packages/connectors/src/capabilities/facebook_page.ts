import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/facebook-pages.md (checked 2026-10-29, re-read 2026-12-02)

const photo: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/bmp', 'image/png', 'image/gif', 'image/tiff'],
  aspectRatios: { min: 0.25, max: 4 }, // unverified: no ratio stated for photos
  maxBytes: 10_000_000,
};

const reel: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4'],
  videoCodec: ['h264', 'hevc', 'vp9', 'av1'],
  audioCodec: ['aac'],
  aspectRatios: { min: 9 / 16, max: 9 / 16, preferred: 9 / 16 },
  minWidth: 540,
  maxBytes: 1_000_000_000, // unverified: file size not specified
  minDurationMs: 3_000,
  maxDurationMs: 90_000,
  maxFps: 60,
};

const pageVideo: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime'], // unverified
  aspectRatios: { min: 0.25, max: 4 }, // unverified
  maxBytes: 1_000_000_000, // unverified: size and duration caps not stated on current pages
  maxDurationMs: 1_200_000, // unverified
};

const storyVideo: MediaSpec = { ...reel, maxDurationMs: 60_000 };

const caption = { max: 5000, unit: 'utf16' } as const; // unverified: feed message limit not stated

export const facebook_page: PlatformCapabilities = {
  platform: 'facebook_page',
  checkedAt: '2026-10-29',
  docUrl: 'https://developers.facebook.com/docs/pages-api/posts',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'field', publishFlow: 'single_call' },
    {
      type: 'feed_image',
      media: { min: 1, max: 1, specs: [photo] },
      caption,
      altText: { max: 1000 }, // unverified: alt_text_custom exists, length not stated
      link: 'in_caption',
      publishFlow: 'single_call',
    },
    {
      type: 'carousel', // multi-photo post via attached_media
      media: { min: 2, max: 10, specs: [photo] }, // unverified: item cap not stated
      caption,
      link: 'in_caption',
      publishFlow: 'container_then_publish', // photos uploaded unpublished, then one /feed call
    },
    {
      type: 'reel_short',
      media: { min: 1, max: 1, specs: [reel] },
      caption,
      link: 'in_caption',
      publishFlow: 'async_poll',
    },
    {
      type: 'video',
      media: { min: 1, max: 1, specs: [pageVideo] },
      caption,
      title: { max: 255, required: false }, // unverified: title length not stated
      link: 'in_caption',
      publishFlow: 'chunked_upload',
    },
    {
      type: 'story',
      media: { min: 1, max: 1, specs: [photo, storyVideo] },
      caption: null,
      link: 'none',
      publishFlow: 'async_poll',
    },
  ],
  nativeScheduling: true, // not used in v1 (decisions.md)
  canReadBackPost: true,
  quota: [
    { scope: 'account', bucket: 'reels', limit: 30, window: 'rolling_24h' },
    { scope: 'account', bucket: 'business_use_case', limit: 'api_reported', window: 'rolling_24h', readEndpoint: 'X-Business-Use-Case-Usage header' },
    { scope: 'app', bucket: 'app_usage', limit: 'api_reported', window: 'per_hour', readEndpoint: 'X-App-Usage header' },
  ],
  requiresHumanConsentPerPost: false,
  disclosureField: 'is_ai_generated', // Reels and video stories only
  reviewGate: {
    name: 'Meta App Review for Page permissions',
    beforeApproval: 'Only Pages whose admins have a role on the app can be posted to.',
  },
};
