import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/slack.md (checked 2026-12-02). Posts go out as the owner's own Slack app
// (chat:write, files:write), because an incoming webhook cannot upload a file.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif'], // the image formats Slack's docs list
  aspectRatios: { min: 0.1, max: 10 }, // unverified: no ratio stated
  maxBytes: 52_428_800, // not stated for uploads; Own Your Post's own 50 MB upload limit
};

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/quicktime'],
  aspectRatios: { min: 0.1, max: 10 }, // unverified
  maxBytes: 52_428_800,
};

// "For best results, limit the text field to 4,000 characters" (Slack truncates past 40,000).
const caption = { max: 4000, unit: 'utf16' } as const;

export const slack: PlatformCapabilities = {
  platform: 'slack',
  checkedAt: '2026-12-02',
  docUrl: 'https://docs.slack.dev/reference/methods/chat.postMessage',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    // Files are uploaded, then shared in one message. 10 is Own Your Post's own cap; Slack states none for this flow.
    { type: 'feed_image', media: { min: 1, max: 10, specs: [image] }, caption, altText: { max: 1000 }, link: 'in_caption', publishFlow: 'chunked_upload' },
    { type: 'video', media: { min: 1, max: 1, specs: [video] }, caption, link: 'in_caption', publishFlow: 'chunked_upload' },
  ],
  nativeScheduling: false,
  canReadBackPost: false, // a post with files has no message id in Slack's answer
  quota: [
    { scope: 'account', bucket: 'messages', limit: 60, window: 'per_minute' }, // "one message per second per channel"
  ],
  requiresHumanConsentPerPost: false,
};
