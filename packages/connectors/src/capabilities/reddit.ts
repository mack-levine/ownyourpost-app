import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/reddit.md (checked 2026-12-16). Reddit stopped self-serve API keys on 2025-11-11 and
// new public API requests on 2026-10-31, so Own Your Post never posts here by itself. The owner picks the
// subreddit, follows its rules, and posts; Own Your Post copies the words and opens Reddit's submit page.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif'], // unverified
  aspectRatios: { min: 0.1, max: 10 }, // unverified
  maxBytes: 20_000_000, // unverified
};

// Title 300 and text 40,000 characters are widely cited (e.g. charactercounter.com/reddit); Reddit's own
// help pages were not readable from here. unverified
const caption = { max: 40_000, unit: 'utf16' } as const;
const title = { max: 300, required: false };

export const reddit: PlatformCapabilities = {
  platform: 'reddit',
  checkedAt: '2026-12-16',
  docUrl: 'https://www.reddit.com/submit',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, title, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'feed_image', media: { min: 1, max: 20, specs: [image] }, caption, title, link: 'in_caption', publishFlow: 'single_call' }, // unverified photo count
  ],
  nativeScheduling: false,
  canReadBackPost: false,
  quota: [],
  requiresHumanConsentPerPost: true,
  reviewGate: { name: 'No public API for new apps', beforeApproval: 'Posted by hand: one tap copies the words and opens Reddit.' },
};
