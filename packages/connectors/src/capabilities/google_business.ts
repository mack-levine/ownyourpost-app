import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/google-business-profile.md (checked 2026-10-29)

const photo: MediaSpec = {
  kind: 'image',
  mime: ['image/jpeg', 'image/png'],
  aspectRatios: { min: 0.25, max: 4, preferred: 1 }, // unverified: not stated
  minWidth: 250,
  minHeight: 250,
  maxBytes: 5_000_000,
};

export const google_business: PlatformCapabilities = {
  platform: 'google_business',
  checkedAt: '2026-10-29',
  docUrl: 'https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts',
  postTypes: [
    {
      type: 'local_post', // topicType STANDARD, EVENT or OFFER; EVENT/OFFER need an event title in overrides
      media: { min: 0, max: 1, specs: [photo] }, // unverified: item count and video specs not stated
      caption: { max: 1500, unit: 'utf16' }, // unverified: summary limit not stated (1,500 commonly cited)
      link: 'field', // call-to-action button
      publishFlow: 'async_poll', // PROCESSING -> LIVE or REJECTED
    },
  ],
  nativeScheduling: true, // scheduledTime; not used in v1
  canReadBackPost: true,
  quota: [
    { scope: 'app', bucket: 'requests', limit: 300, window: 'per_minute' },
    { scope: 'account', bucket: 'edits', limit: 10, window: 'per_minute' }, // unverified: stated for Business Information API
  ],
  requiresHumanConsentPerPost: false,
  reviewGate: {
    name: 'Business Profile API Basic Access application',
    beforeApproval: 'Quota is 0 requests a minute, so every call fails.',
  },
};
