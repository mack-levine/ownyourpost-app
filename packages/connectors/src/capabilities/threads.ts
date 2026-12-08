import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/threads.md (checked 2026-10-29; sign-in and text posting re-read 2026-11-10;
// photos, carousels and alt text re-read 2026-11-11)

// Only limits Threads refuses a photo for are encoded here, because a failed check asks for a re-render.
// Width is not one: Threads scales a photo narrower than 320 up and one wider than 1440 down itself.
// Colour other than sRGB is converted by Threads, so it is not checked either.
const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png'],
  aspectRatios: { min: 0.1, max: 10 }, // the docs say "10:1"; reading it as both ways (1:10 too) is unverified
  maxBytes: 8_000_000, // "8 MB"; read as 8,000,000 bytes, the smaller reading
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime'],
  aspectRatios: { min: 0.01, max: 10, preferred: 9 / 16 },
  maxBytes: 1_000_000_000,
  maxDurationMs: 300_000,
  maxFps: 60,
};

// 500 characters with emoji counted by their UTF-8 byte length. Counting every character
// by bytes never under-counts, so it is the safe reading. unverified for accented letters
const caption = { max: 500, unit: 'bytes_utf8' } as const;

export const threads: PlatformCapabilities = {
  platform: 'threads',
  checkedAt: '2026-11-11',
  docUrl: 'https://developers.facebook.com/docs/threads/posts',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    {
      type: 'feed_image',
      media: { min: 1, max: 1, specs: [image] },
      caption,
      altText: { max: 1000 }, // alt_text, up to 1,000 characters, on image and video containers
      link: 'in_caption',
      publishFlow: 'container_then_publish',
    },
    {
      type: 'video',
      media: { min: 1, max: 1, specs: [video] },
      caption,
      altText: { max: 1000 },
      link: 'in_caption',
      publishFlow: 'container_then_publish',
    },
    {
      // 2 to 20 items. Alt text goes on each item's container; the words go on the carousel container.
      // Own Your Post's connector posts photo carousels only so far; a video item is refused at publish.
      type: 'carousel',
      media: { min: 2, max: 20, specs: [image, video] },
      caption,
      altText: { max: 1000 },
      link: 'in_caption',
      publishFlow: 'container_then_publish',
    },
  ],
  links: { max: 5 },
  nativeScheduling: false,
  canReadBackPost: true,
  quota: [
    { scope: 'account', bucket: 'posts', limit: 250, window: 'rolling_24h', readEndpoint: 'GET /{user-id}/threads_publishing_limit' },
    { scope: 'account', bucket: 'replies', limit: 1000, window: 'rolling_24h', readEndpoint: 'GET /{user-id}/threads_publishing_limit' },
    { scope: 'account', bucket: 'deletes', limit: 100, window: 'rolling_24h', readEndpoint: 'GET /{user-id}/threads_publishing_limit' },
  ],
  requiresHumanConsentPerPost: false,
  reviewGate: {
    name: 'Meta App Review for Threads permissions',
    beforeApproval: 'Only Threads testers added under App roles can publish.',
  },
};
