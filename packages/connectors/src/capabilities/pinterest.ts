import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/pinterest.md (checked 2026-10-29)

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png'],
  aspectRatios: { min: 0.5, max: 1.91, preferred: 2 / 3 }, // unverified: image range borrowed from the video range; taller than 2:3 may be cut off
  maxBytes: 20_000_000,
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime', 'video/x-m4v'],
  videoCodec: ['h264', 'hevc'],
  aspectRatios: { min: 0.5, max: 1.91, preferred: 2 / 3 },
  maxBytes: 2_000_000_000,
  minDurationMs: 4_000,
  maxDurationMs: 900_000,
};

const carouselImage: MediaSpec = { ...image, aspectRatios: { min: 2 / 3, max: 1, preferred: 2 / 3 } };

const title = { max: 100, required: false };
const description = { max: 800, unit: 'utf16' } as const; // unverified: "characters", unit not stated

export const pinterest: PlatformCapabilities = {
  platform: 'pinterest',
  checkedAt: '2026-10-29',
  docUrl: 'https://developers.pinterest.com/docs/work-with-organic-content-and-users/create-boards-and-pins/',
  postTypes: [
    {
      type: 'pin',
      media: { min: 1, max: 1, specs: [image, video] },
      title,
      caption: description,
      altText: { max: 500 },
      coverFrame: true, // video Pins need a cover
      link: 'field',
      publishFlow: 'async_poll', // images are a single call; video needs media upload and polling
    },
    {
      type: 'carousel', // unverified: organic carousels may no longer render as carousels
      media: { min: 2, max: 5, specs: [carouselImage] },
      title,
      caption: description,
      altText: { max: 500 },
      link: 'field',
      publishFlow: 'single_call',
    },
  ],
  links: { max: 1 }, // the link field holds one URL (2,048 chars)
  nativeScheduling: false,
  canReadBackPost: true, // business accounts only for apps registered after 2026-09-14
  quota: [
    { scope: 'account', bucket: 'org_write', limit: 100, window: 'per_minute', readEndpoint: 'x-ratelimit-remaining header' },
    { scope: 'app', bucket: 'trial_org_write', limit: 300, window: 'calendar_day_utc' }, // Trial access only; unverified day boundary
    { scope: 'app', bucket: 'trial_all_calls', limit: 1000, window: 'calendar_day_utc' }, // unverified day boundary
  ],
  // Guidelines allow scheduling only if the end user chooses each Pin (decisions.md 2026-10-29).
  requiresHumanConsentPerPost: true,
  disclosureField: 'ai_disclosures',
  reviewGate: {
    name: 'Pinterest Standard access',
    beforeApproval: 'Trial access: Pins are sandbox-only and visible only to their creator; 1,000 calls a day.',
  },
};
