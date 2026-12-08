// TikTok photo posts. Docs re-read 2026-11-29:
// https://developers.tiktok.com/doc/content-posting-api-reference-photo-post (page updated 2026-11-25)
// https://developers.tiktok.com/doc/content-posting-api-get-started (page updated 2026-11-26)
// Differences from docs/platforms/tiktok.md (2026-10-29) are recorded at the bottom of that file.
import type { PlatformError } from '../types';

export const TIKTOK_API = 'https://open.tiktokapis.com';
export const PHOTO_INIT = '/v2/post/publish/content/init/';
export const STATUS_FETCH = '/v2/post/publish/status/fetch/';
export const CREATOR_INFO = '/v2/post/publish/creator_info/query/';

export type TikTokPostMode = 'DIRECT_POST' | 'MEDIA_UPLOAD';
export type TikTokPrivacy = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';

export const TIKTOK_PRIVACY: readonly TikTokPrivacy[] = [
  'PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY',
];

export interface PhotoInitInput {
  mode: TikTokPostMode;
  imageUrls: string[];
  coverIndex: number;
  title?: string;
  description?: string;
  privacyLevel?: string;
  /** Comments stay off unless the owner turns them on. */
  allowComment?: boolean;
  yourBrand?: boolean;
  brandedContent?: boolean;
  /** Sent only when the owner asked for the synthetic-content label. Never inferred. */
  labelSynthetic?: boolean;
}

export function utf16Slice(s: string, maxUnits: number): string {
  let units = 0;
  let out = '';
  for (const ch of s) {
    const n = ch.length;
    if (units + n > maxUnits) break;
    units += n;
    out += ch;
  }
  return out;
}

/** The JSON body for /v2/post/publish/content/init/. Photo source is always PULL_FROM_URL. */
export function photoInitBody(input: PhotoInitInput): Record<string, unknown> {
  const urls = input.imageUrls.slice(0, 35);
  const postInfo: Record<string, unknown> = {};
  if (input.title) postInfo.title = utf16Slice(input.title, 90);
  if (input.description) postInfo.description = utf16Slice(input.description, 4000);
  if (input.mode === 'DIRECT_POST') {
    postInfo.privacy_level = input.privacyLevel;
    postInfo.disable_comment = input.allowComment !== true;
    postInfo.auto_add_music = false;
    postInfo.brand_content_toggle = input.brandedContent === true;
    postInfo.brand_organic_toggle = input.yourBrand === true;
  }
  const body: Record<string, unknown> = {
    media_type: 'PHOTO',
    post_mode: input.mode,
    post_info: postInfo,
    source_info: {
      source: 'PULL_FROM_URL',
      photo_cover_index: Math.min(Math.max(0, input.coverIndex), Math.max(0, urls.length - 1)),
      photo_images: urls,
    },
  };
  if (input.labelSynthetic === true) body.is_aigc = true;
  return body;
}

export interface TikTokEnvelope {
  data?: { publish_id?: string; status?: string; fail_reason?: string; publicaly_available_post_id?: string[] };
  error?: { code?: string; message?: string };
}

export function parseEnvelope(status: number, body: unknown): { http: number; code: string; message: string; data: TikTokEnvelope['data'] } {
  const env = (body && typeof body === 'object' ? body : {}) as TikTokEnvelope;
  return {
    http: status,
    code: env.error?.code || (status >= 200 && status < 300 ? 'ok' : 'http_error'),
    message: env.error?.message || '',
    data: env.data,
  };
}

const MESSAGES: Record<string, Pick<PlatformError, 'class' | 'ownerMessage' | 'ownerAction' | 'mayHavePublished' | 'affectsAccount'>> = {
  unaudited_client_can_only_post_to_private_accounts: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok only lets an unaudited app post to a private account, as a private post.',
    ownerAction: 'Send this to your TikTok inbox instead, or download the slides and post them yourself. Public posts wait on TikTok\'s audit.',
  },
  url_ownership_unverified: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok would not fetch the photos, because the address they live at is not verified for this app.',
    ownerAction: 'Verify the media domain in the TikTok developer app, or download the slides and post them yourself.',
  },
  privacy_level_option_mismatch: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok does not offer that privacy choice on this account.',
    ownerAction: 'Open the post, pick another privacy option, and try again.',
  },
  spam_risk_too_many_posts: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok\'s daily post limit for this account is used up.',
    ownerAction: 'Download the slides and post them yourself, or try again tomorrow.',
  },
  spam_risk_too_many_pending_share: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok is holding the maximum number of unfinished inbox drafts for this account.',
    ownerAction: 'Finish or delete a draft in the TikTok app, then try again. The limit is 5 in 24 hours.',
  },
  spam_risk_user_banned_from_posting: {
    class: 'permanent', mayHavePublished: false,
    ownerMessage: 'TikTok says this account cannot post right now.',
    ownerAction: 'Check the account in the TikTok app. Own Your Post will not keep retrying.',
  },
  reached_active_user_cap: {
    class: 'retryable', mayHavePublished: false,
    ownerMessage: 'TikTok\'s daily limit for this app is used up.',
    ownerAction: 'Nothing to change on the post. Own Your Post will try again after the limit resets.',
  },
  access_token_invalid: {
    class: 'user_fixable', mayHavePublished: false, affectsAccount: true,
    ownerMessage: 'TikTok disconnected this account.',
    ownerAction: 'Connect it again, then press Retry.',
  },
  scope_not_authorized: {
    class: 'user_fixable', mayHavePublished: false, affectsAccount: true,
    ownerMessage: 'TikTok did not grant permission to post photos.',
    ownerAction: 'Connect the account again and approve posting.',
  },
  rate_limit_exceeded: {
    class: 'retryable', mayHavePublished: false,
    ownerMessage: 'TikTok asked us to slow down.',
    ownerAction: 'Nothing to change. Own Your Post will try again shortly.',
  },
  app_version_check_failed: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'The TikTok app on that phone is too old to receive a photo draft.',
    ownerAction: 'Update TikTok to 31.8 or later, or post the downloaded slides yourself.',
  },
  invalid_param: {
    class: 'user_fixable', mayHavePublished: false,
    ownerMessage: 'TikTok refused the photo post as sent.',
    ownerAction: 'Check the caption and the photos, then try again. If it keeps happening, download the slides and post them yourself.',
  },
  internal_error: {
    class: 'retryable', mayHavePublished: true,
    ownerMessage: 'TikTok had an error and may or may not have taken the post.',
    ownerAction: 'Own Your Post will look for it before trying again.',
  },
};

export function classifyTikTok(http: number, code: string, message = ''): PlatformError {
  const known = MESSAGES[code];
  if (known) return { ...known, code: `tiktok.${code}`, platformCode: code };
  if (http === 429) return { ...MESSAGES.rate_limit_exceeded!, code: 'tiktok.rate_limit_exceeded', platformCode: code };
  if (http >= 500 || code === 'internal_error') return { ...MESSAGES.internal_error!, code: 'tiktok.internal_error', platformCode: code };
  if (http === 401) return { ...MESSAGES.access_token_invalid!, code: 'tiktok.access_token_invalid', platformCode: code };
  return {
    class: 'permanent', code: 'tiktok.rejected', platformCode: code, mayHavePublished: false,
    ownerMessage: message ? `TikTok refused the post: ${message.slice(0, 180)}` : 'TikTok refused the post.',
    ownerAction: 'Download the slides and post them yourself.',
  };
}

export type PhotoStatus = 'processing' | 'inbox' | 'published' | 'failed';

export function mapPhotoStatus(status: string | undefined, failReason?: string): { state: PhotoStatus; reason?: string } {
  switch (status) {
    case 'SEND_TO_USER_INBOX': return { state: 'inbox' };
    case 'PUBLISH_COMPLETE': return { state: 'published' };
    case 'FAILED': return { state: 'failed', reason: failReason };
    default: return { state: 'processing' };
  }
}
