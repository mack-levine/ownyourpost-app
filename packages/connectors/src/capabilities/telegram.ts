import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/telegram.md (checked 2026-12-02). Own Your Post uploads every file, so the upload
// limits apply: 10 MB for a photo, 50 MB for a video.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png'],
  aspectRatios: { min: 0.05, max: 20 }, // "Width and height ratio must be at most 20"
  maxWidth: 9999, // "width and height must not exceed 10000 in total": the sum is checked when the post is made
  maxHeight: 9999,
  maxBytes: 10_000_000, // "10 MB"; read as 10,000,000 bytes, the smaller reading
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4'], // "Telegram clients support MPEG4 videos"
  aspectRatios: { min: 0.05, max: 20 }, // unverified: no ratio stated for video
  maxBytes: 50_000_000, // "up to 50 MB"
};

// "characters after entities parsing", counted here in UTF-16 code units. unverified for emoji.
const words = { max: 4096, unit: 'utf16' } as const;
const caption = { max: 1024, unit: 'utf16' } as const;

export const telegram: PlatformCapabilities = {
  platform: 'telegram',
  checkedAt: '2026-12-02',
  docUrl: 'https://core.telegram.org/bots/api',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption: words, link: 'in_caption', publishFlow: 'single_call' },
    // One photo alone, or 2 to 10 as an album (sendMediaGroup).
    { type: 'feed_image', media: { min: 1, max: 10, specs: [image] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, link: 'in_caption', publishFlow: 'single_call' },
  ],
  nativeScheduling: false,
  canReadBackPost: false, // a bot cannot read a channel's messages
  quota: [
    { scope: 'account', bucket: 'messages', limit: 20, window: 'per_minute' }, // FAQ: "no more than 20 messages per minute" in a group; one a second in a chat
  ],
  requiresHumanConsentPerPost: false,
};
