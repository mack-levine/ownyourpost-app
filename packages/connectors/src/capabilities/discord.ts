import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/discord.md (checked 2026-12-02). Posts go through a channel's incoming webhook.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no ratio stated
  maxBytes: 20_971_520, // "The default limit is 20 MiB", per file
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime', 'video/webm'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no ratio stated
  maxBytes: 20_971_520,
};

// "up to 2000 characters", counted here in UTF-16 code units, which is never fewer. unverified
const caption = { max: 2000, unit: 'utf16' } as const;

export const discord: PlatformCapabilities = {
  platform: 'discord',
  checkedAt: '2026-12-02',
  docUrl: 'https://docs.discord.com/developers/resources/webhook',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    // Up to 10 attachments; alt text is the attachment description, up to 1,024.
    { type: 'feed_image', media: { min: 1, max: 10, specs: [image] }, caption, altText: { max: 1024 }, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, altText: { max: 1024 }, link: 'in_caption', publishFlow: 'single_call' },
  ],
  nativeScheduling: false,
  canReadBackPost: true,
  quota: [], // Discord says not to hard-code its limits; the answer's headers say when to wait
  requiresHumanConsentPerPost: false,
};
