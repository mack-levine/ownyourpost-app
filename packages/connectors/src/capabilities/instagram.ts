import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/instagram.md (checked 2026-10-29, re-read 2026-12-02)

const feedImage: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg'],
  aspectRatios: { min: 0.8, max: 1.91 },
  // Width 320-1440 is scaled by Instagram rather than refused, so it is not enforced here.
  maxBytes: 8_388_608,
};

const reel: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime'],
  videoCodec: ['h264', 'hevc'],
  audioCodec: ['aac'],
  aspectRatios: { min: 0.01, max: 10, preferred: 9 / 16 },
  maxWidth: 1920,
  maxBytes: 300_000_000,
  minDurationMs: 3_000,
  maxDurationMs: 900_000,
  maxFps: 60,
};

const storyImage: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg'],
  aspectRatios: { min: 0.1, max: 10, preferred: 9 / 16 }, // unverified: only 9:16 "recommended" is stated
  maxBytes: 8_388_608,
};

const storyVideo: MediaSpec = {
  ...reel,
  aspectRatios: { min: 0.1, max: 10, preferred: 9 / 16 },
  maxBytes: 100_000_000,
  maxDurationMs: 60_000,
};

const caption = { max: 2200, unit: 'utf16' } as const; // unverified: doc says "characters"; utf16 counts emoji high, so it is the safe reading

export const instagram: PlatformCapabilities = {
  platform: 'instagram',
  checkedAt: '2026-10-29',
  docUrl: 'https://developers.facebook.com/docs/instagram-platform/content-publishing',
  postTypes: [
    {
      type: 'feed_image',
      media: { min: 1, max: 1, specs: [feedImage] },
      caption,
      altText: { max: 1000 },
      collaborators: { max: 3 },
      link: 'none',
      publishFlow: 'container_then_publish',
    },
    {
      type: 'carousel',
      // unverified: minimum of 2 items is not stated; video items use the Reels spec (not stated separately)
      media: { min: 2, max: 20, specs: [feedImage, reel] },
      caption,
      collaborators: { max: 3 },
      link: 'none',
      publishFlow: 'container_then_publish',
    },
    {
      type: 'reel_short',
      media: { min: 1, max: 1, specs: [reel] },
      caption,
      coverFrame: true,
      collaborators: { max: 3 },
      link: 'none',
      publishFlow: 'container_then_publish',
    },
    {
      type: 'story',
      media: { min: 1, max: 1, specs: [storyImage, storyVideo] },
      caption: null, // unverified: no caption field documented for stories
      link: 'none',
      publishFlow: 'container_then_publish',
    },
  ],
  hashtags: { max: 30 },
  mentions: { max: 20 },
  nativeScheduling: false,
  canReadBackPost: true,
  quota: [
    // Doc states both 100 and 50 posts per 24 h; 50 is the safe ceiling. unverified which is current
    { scope: 'account', bucket: 'media_publish', limit: 50, window: 'rolling_24h', readEndpoint: 'GET /<IG_ID>/content_publishing_limit' },
    { scope: 'account', bucket: 'containers', limit: 400, window: 'rolling_24h' },
    { scope: 'account', bucket: 'business_use_case', limit: 'api_reported', window: 'rolling_24h', readEndpoint: 'X-Business-Use-Case-Usage header' },
  ],
  requiresHumanConsentPerPost: false,
  disclosureField: 'is_ai_generated', // set on the carousel container only, never on children
  reviewGate: {
    name: 'Meta App Review (Advanced Access) and Business Verification',
    beforeApproval: 'Only accounts with a role on the app, or accounts we own, can publish.',
  },
};
