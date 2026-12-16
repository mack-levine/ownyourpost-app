import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/substack.md (checked 2026-12-16). Substack has no posting API: its Developer API
// (https://substack.com/api-tos) reads public profile and publication data only. Own Your Post never posts here
// by itself; the owner posts a Note (or a post) on Substack and is reminded, with the words copied.

const image: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'], // unverified: no file rules published
  aspectRatios: { min: 0.1, max: 10 }, // unverified
  maxBytes: 20_000_000, // unverified: Own Your Post's own cap for a hand-posted photo
};

// unverified: Substack states no limit for a Note; this only stops runaway text.
const caption = { max: 10_000, unit: 'utf16' } as const;

export const substack: PlatformCapabilities = {
  platform: 'substack',
  checkedAt: '2026-12-16',
  docUrl: 'https://support.substack.com/hc/en-us/articles/14564821756308-Getting-started-on-Substack-Notes',
  postTypes: [
    { type: 'text', media: { min: 0, max: 0, specs: [] }, caption, link: 'in_caption', publishFlow: 'single_call' },
    { type: 'feed_image', media: { min: 1, max: 10, specs: [image] }, caption, link: 'in_caption', publishFlow: 'single_call' }, // unverified photo count
  ],
  nativeScheduling: false,
  canReadBackPost: false,
  quota: [],
  requiresHumanConsentPerPost: true, // the owner posts it themselves
  reviewGate: { name: 'No posting API', beforeApproval: 'Posted by hand: one tap copies the words and opens Substack Notes.' },
};
