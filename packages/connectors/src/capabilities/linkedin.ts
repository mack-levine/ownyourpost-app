import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/linkedin.md (checked 2026-10-29). Describes personal posting (w_member_social).

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/gif', 'image/png'],
  aspectRatios: { min: 0.25, max: 4 }, // unverified: only a 36,152,320-pixel cap is stated
  maxBytes: 10_000_000, // unverified: byte limit not stated
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4'],
  aspectRatios: { min: 0.25, max: 4 }, // unverified: organic video ratios not stated
  maxBytes: 500_000_000, // doc also says 5 GB at upload init; 500 MB until verified
  minDurationMs: 3_000,
  maxDurationMs: 1_800_000,
};

const document: MediaSpec = {
  kind: 'document',
  mime: [
    'application/pdf',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  aspectRatios: { min: 0, max: Number.POSITIVE_INFINITY },
  maxBytes: 100_000_000,
};

const caption = { max: 3000, unit: 'utf16' } as const; // unverified: counting unit not stated

export const linkedin: PlatformCapabilities = {
  platform: 'linkedin',
  checkedAt: '2026-10-29',
  docUrl: 'https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'feed_image', media: { min: 1, max: 1, specs: [image] }, caption, altText: { max: 4086 }, link: 'in_caption', publishFlow: 'async_poll' },
    { type: 'carousel', media: { min: 2, max: 20, specs: [image] }, caption, altText: { max: 4086 }, link: 'in_caption', publishFlow: 'async_poll' }, // MultiImage
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, link: 'in_caption', publishFlow: 'chunked_upload' },
    {
      type: 'document',
      media: { min: 1, max: 1, specs: [document] },
      caption,
      title: { max: 400, required: true }, // unverified: title length not stated
      link: 'in_caption',
      publishFlow: 'async_poll',
    },
  ],
  nativeScheduling: false,
  canReadBackPost: false, // r_member_social is closed: personal posts end as 'accepted_only'
  quota: [
    // Standard limits are unpublished; these are the Community Management API Development tier numbers. unverified for Share on LinkedIn
    { scope: 'app', bucket: 'calls', limit: 500, window: 'calendar_day_utc' },
    { scope: 'account', bucket: 'calls', limit: 100, window: 'calendar_day_utc' },
  ],
  requiresHumanConsentPerPost: false,
  reviewGate: {
    name: 'Community Management API (company pages)',
    beforeApproval: 'Only personal posting through Share on LinkedIn; company pages are blocked.',
  },
};
