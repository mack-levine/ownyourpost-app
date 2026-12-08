import type { MediaSpec, PlatformCapabilities } from '../types';

// Source: docs/platforms/tiktok.md (checked 2026-10-29)

const video: MediaSpec = {
  kind: 'video',
  mime: ['video/mp4', 'video/webm', 'video/quicktime'],
  videoCodec: ['h264', 'hevc', 'vp8', 'vp9'],
  // No ratio stated; these bounds follow from the 360-4096 px side limits. unverified
  aspectRatios: { min: 360 / 4096, max: 4096 / 360, preferred: 9 / 16 },
  minWidth: 360,
  maxWidth: 4096,
  minHeight: 360,
  maxHeight: 4096,
  maxBytes: 4_000_000_000,
  maxDurationMs: 600_000, // per-creator cap may be lower: overrides.maxVideoPostDurationSec
  maxFps: 60,
};

const photo: MediaSpec = {
  kind: 'image',
  mime: ['image/webp', 'image/jpeg'],
  aspectRatios: { min: 0.25, max: 4 }, // unverified: not stated
  maxBytes: 20_000_000,
};

export const tiktok: PlatformCapabilities = {
  platform: 'tiktok',
  checkedAt: '2026-10-29',
  docUrl: 'https://developers.tiktok.com/doc/content-posting-api-reference-direct-post',
  postTypes: [
    {
      type: 'video',
      media: { min: 1, max: 1, specs: [video] },
      caption: { max: 2200, unit: 'utf16' },
      coverFrame: true, // unverified: cover selection not on pages read
      link: 'none',
      publishFlow: 'async_poll',
    },
    {
      type: 'carousel', // photo post
      media: { min: 1, max: 35, specs: [photo] }, // unverified: minimum not stated
      title: { max: 90, required: false },
      caption: { max: 4000, unit: 'utf16' }, // description
      link: 'none',
      publishFlow: 'async_poll',
    },
  ],
  nativeScheduling: false,
  canReadBackPost: true, // only once public and moderated (publicaly_available_post_id)
  quota: [
    // "about 15 posts/day per creator", shared across every app the creator uses. unverified window
    { scope: 'account', bucket: 'posts', limit: 15, window: 'rolling_24h' },
    { scope: 'account', bucket: 'post_init', limit: 6, window: 'per_minute' },
    { scope: 'account', bucket: 'creator_info', limit: 20, window: 'per_minute' },
    { scope: 'account', bucket: 'status_fetch', limit: 30, window: 'per_minute' },
  ],
  requiresHumanConsentPerPost: true,
  disclosureField: 'is_aigc',
  requiredChoices: ['privacyLevel'],
  requiredUi: [
    'creator_nickname',            // fetch creator info fresh on every render and show the target account
    'duration_check',              // against max_video_post_duration_sec
    'editable_caption',
    'privacy_dropdown_no_default', // from privacy_level_options; owner must pick
    'interaction_toggles_off_by_default', // comment, duet, stitch; photo posts show comment only
    'commercial_content_toggle',   // off by default; "Your brand" / "Branded content", one required when on
    'branded_content_not_private',
    'consent_line',                // Music Usage Confirmation / Branded Content Policy wording
    'content_preview',
    'no_watermarks',
    'explicit_upload_consent',
    'processing_notice_and_status',
  ],
  reviewGate: {
    name: 'TikTok Content Posting API audit',
    beforeApproval: 'Posts are private (only me), the target account must be private, and at most 5 users can post per 24 hours.',
  },
};
