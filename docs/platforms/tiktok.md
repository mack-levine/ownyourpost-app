Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://developers.tiktok.com/doc/content-posting-api-get-started
2. https://developers.tiktok.com/doc/content-sharing-guidelines
3. https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
4. https://developers.tiktok.com/doc/content-posting-api-reference-photo-post
5. https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
6. https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
7. https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
8. https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status
9. https://developers.tiktok.com/doc/oauth-user-access-token-management
10. https://developers.tiktok.com/doc/tiktok-api-scopes
11. https://developers.tiktok.com/doc/tiktok-api-v2-rate-limit
12. https://developers.tiktok.com/doc/webhooks-overview
13. https://developers.tiktok.com/doc/webhooks-events
14. https://developers.tiktok.com/doc/webhooks-verification
15. https://developers.tiktok.com/doc/tiktok-api-v2-video-object
16. https://developers.tiktok.com/doc/tiktok-api-v2-video-list
17. https://developers.tiktok.com/doc/app-review-guidelines
18. https://developers.tiktok.com/doc/changelog
19. https://bundle.social/blog/tiktok-api-approval and https://adaptlypost.com/blog/why-does-my-app-need-approval-post-tiktok (secondary, failure modes only; via search summary)

API version current today: TikTok API v2 (`open.tiktokapis.com/v2/...`) [3][9]. Changelog shows no Content Posting API changes in 2025-2026 [18].

## Auth flow and scopes/permissions
- OAuth 2 code flow (Login Kit); token endpoint `POST https://open.tiktokapis.com/v2/oauth/token/`; PKCE `code_verifier` required for mobile and desktop apps only [9].
- Scopes: `video.publish` (Direct Post), `video.upload` (send to inbox as draft), `video.list` (read public videos), `user.info.basic`, `user.info.profile`, `user.info.stats` (likes, followers, following, video count) [10].
- Prerequisites: add Content Posting API product, enable Direct Post configuration, get `video.publish` approved [1].

## Token lifetimes and refresh rules
- Access token 24 h (`expires_in` 86400); refresh token 365 days (`refresh_expires_in` 31536000) [9].
- Refresh without user consent; response may return a new refresh token, which must replace the old one [9].
- Revoke: `POST /v2/oauth/revoke/` [9]. Auth code lifetime: not stated (unverified).

## App review or audit requirements and what is blocked until approved
- Two gates: app review (scopes/products) [17] and a separate Content Posting API audit (application at developers.tiktok.com/application/content-posting-api) [1].
- Unaudited clients: all content restricted to private viewing; init blocked with `unaudited_client_can_only_post_to_private_accounts` unless the target account is private; max 5 posting users per 24 h; accounts must be private at posting time [1][2][3].
- App review asks for: working website (not a landing/login page), visible Privacy Policy and ToS, up to 5 demo videos (50 MB each) showing every selected product and scope end to end, sandbox demo if never approved, domain in video matching website [17].
- Audit timing: "several days to two weeks" per secondary source [19] (unverified in official docs).

## Post types available through the API
- Direct Post video: `POST /v2/post/publish/video/init/` [3].
- Photo post (carousel of images): `POST /v2/post/publish/content/init/`, `media_type=PHOTO`, `post_mode` DIRECT_POST or MEDIA_UPLOAD, up to 35 images, PULL_FROM_URL only [4].
- Upload to inbox (draft, creator finishes in app): `POST /v2/post/publish/inbox/video/init/`, `video.upload`; no caption field; max 5 pending shares per 24 h; MEDIA_UPLOAD for photos needs TikTok app 31.8+ [4][5].

## Caption, title, hashtag and mention limits
- Video `title` (caption): 2200 UTF-16 runes [3].
- Photo `title` 90 UTF-16 runes; `description` 4000 [4].
- Separate hashtag or mention caps: not documented (unverified).

## Media specs
- Video: MP4 (recommended), WebM, MOV; H.264 (recommended), H.265, VP8, VP9; 23-60 FPS; 360-4096 px both sides; up to 4 GB; up to 10 minutes via API, but per-creator cap from `max_video_post_duration_sec` (3, 5 or 10 min) [6][7].
- Photos: WebP or JPEG, up to 1080p, 20 MB each [6]; up to 35 per post [4].
- Aspect ratio requirement: not stated (unverified).

## Publish flow
- 1) `POST /v2/post/publish/creator_info/query/` [7]. 2) init (video or content) with `source` FILE_UPLOAD or PULL_FROM_URL [3]. 3) FILE_UPLOAD: PUT chunks to `upload_url` (valid 1 hour) [3]. 4) `POST /v2/post/publish/status/fetch/` with `publish_id` [8].
- Chunks: 5-64 MB, final chunk up to 128 MB, 1-1000 chunks, sequential; files under 5 MB single chunk; over 64 MB must chunk [6].
- PULL_FROM_URL: domain or URL prefix must be verified via DNS; HTTPS, no redirects, reachable for up to 1 hour; else `url_ownership_unverified` [6].
- Status values: PROCESSING_UPLOAD, PROCESSING_DOWNLOAD, SEND_TO_USER_INBOX, PUBLISH_COMPLETE, FAILED; `publicaly_available_post_id` only once public and moderated (moderation usually about 1 minute, can take hours) [8].

## Rate limits and how to read remaining quota
- Per user token: video init 6/min [3]; photo init 6/min [4]; inbox init 6/min [5]; creator_info 20/min [7]; status fetch 30/min [8].
- `/v2/user/info/`, `/v2/video/list/`, `/v2/video/query/`: 600 per 1-minute sliding window; 429 `rate_limit_exceeded` [11].
- Post caps: about 15 posts/day per creator shared across all API clients [2]; `spam_risk_too_many_posts`; client-wide `reached_active_user_cap` [7].
- No remaining-quota headers documented [11].

## Native scheduling support
- None: no schedule field in Direct Post or photo init parameters [3][4]. Scheduler must call init at post time.

## Analytics fields and delay
- Post: `like_count`, `comment_count`, `share_count`, `view_count` plus id, create_time, duration, title, is_aigc, etc. via `/v2/video/list/` (public videos only, max 20 per page, cursor) and `/v2/video/query/` [15][16].
- Account: `user.info.stats` gives likes, followers, following, video count [10].
- No impressions/reach/watch-time in these APIs (not listed in [15]). Delay: not stated (unverified). `cover_image_url` TTL 6 hours [15].

## Webhooks offered
- Posting: `post.publish.failed`, `post.publish.complete`, `post.publish.inbox_delivered`, `post.publish.publicly_available`, `post.publish.no_longer_publicaly_available` [8].
- `authorization.removed` (reason 0-5; token already revoked), `video.upload.failed`, `video.publish.completed` (Video Kit), `portability.download.ready` [13].
- Delivery: HTTPS POST, respond 200 immediately, retries with exponential backoff for up to 72 h, at-least-once (dedupe) [12]. Verify `TikTok-Signature` (`t=`, `s=`): HMAC-SHA256 of `timestamp + "." + body` with client_secret; tolerance window is ours to pick [14].

## Data deletion / deauthorization callback requirements
- Deauthorization arrives as `authorization.removed` webhook; subscribed by default once a callback URL is set [13].
- A formal data-deletion callback requirement like Meta's: not found in pages read (unverified). Privacy Policy and ToS must be public for app review [17].

## Known failure modes (developer forums)
- TikTok has no public developer forum; these come from official error tables plus secondary vendor write-ups [19].
- Posting public from an unaudited app fails at init (`unaudited_client_can_only_post_to_private_accounts`); approval of `video.publish` alone does not lift it [3][19].
- `spam_risk_too_many_posts` when a creator posts from several tools, since the cap is shared [2][7].
- `privacy_level_option_mismatch` when sending a privacy value not in that creator's `privacy_level_options` [3].
- `url_ownership_unverified` for PULL_FROM_URL from unverified domains (common with signed S3/CDN URLs) [3][6].
- Status `FAILED` with `spam_risk_text`, `spam_risk_user_banned_from_posting`, `auth_removed` (do not retry) vs `internal`, `video_pull_failed` (retry) [8].

## Synthetic-content disclosure
- `is_aigc` boolean (default false) in `post_info` for video and photo Direct Post; labels the post; readable on the video object [3][4][15].

## Required Direct Post UX (from content sharing guidelines [2]; audit fails without these)
1. Fetch creator info fresh each time the post page renders; show the creator's nickname (target account). If creator info says they cannot post, stop and tell them to try later.
2. Check video duration against `max_video_post_duration_sec`.
3. Title/caption the user can enter and edit; no preset text they cannot change.
4. Privacy dropdown built from `privacy_level_options`, no default; user must pick.
5. Interaction toggles Allow Comment, Duet, Stitch: none on by default; grey out any the creator has disabled; photo posts show only Allow Comment.
6. Commercial content disclosure toggle, off by default. When on, checkboxes "Your brand" and "Branded content"; at least one required, publish button disabled otherwise, hover text "You need to indicate if your content promotes yourself, a third party, or both." Labels shown: Your brand -> "Promotional content"; Branded content (or both) -> "Paid partnership".
7. Branded content cannot be private: disable "only me" when Branded content is checked (hover "Branded content visibility cannot be set to private."), or auto-switch to public and tell the user.
8. Consent line before the publish button: "By posting, you agree to TikTok's Music Usage Confirmation" (no disclosure or Your brand only); "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation" (Branded content, alone or with Your brand).
9. Preview of the content.
10. No watermarks, logos or promotional text added by our app.
11. Upload only after the user expressly consents.
12. Tell the user processing can take a few minutes; show post status via status fetch or webhooks.
- Not required by the current page: creator avatar display, a cancel control, a synthetic-content toggle [2].

## Differences from the brief
- Unaudited apps post private/self-only: confirmed, and stricter: the target account itself must be private or init fails, and max 5 users per 24 h [1][2][3].
- Required UX: the brief's list (creator info, privacy choice, interaction settings, explicit consent) is incomplete; the guidelines also require nickname display, duration check, editable caption, no-default privacy, commercial content disclosure with exact labels and consent strings, branded-content-not-private rule, preview, no watermarks, processing notice and status display [2].
- Not in brief: about 15 posts/day per creator shared across apps [2]; no native scheduling [3]; PULL_FROM_URL needs DNS-verified domain [6]; photo posts up to 35 images [4]; `is_aigc` flag [3].

## Re-read 2026-11-29 (Slideshow Studio photo posting)

Pages opened that day:

- https://developers.tiktok.com/doc/content-posting-api-reference-photo-post (page says last updated 2026-11-25)
- https://developers.tiktok.com/doc/content-posting-api-get-started (page says last updated 2026-11-26)

Differences from the 2026-10-29 notes above:

- `is_aigc` on a photo init is a top-level boolean on `/v2/post/publish/content/init/`, not only a field inside video `post_info`. SentStamp sends it only when the owner ticks the label on that post, and otherwise omits it.
- `MEDIA_UPLOAD` for photos now accepts `title` and `description`. They show up in TikTok’s edit flow after the inbox notification. `post_info` is required for both modes.
- For `DIRECT_POST`, `brand_content_toggle` and `brand_organic_toggle` are required booleans. Comments, music and both brand toggles are sent off unless the owner turns one on.
- Privacy is required for direct post only. An inbox draft does not send `privacy_level`; the creator picks it in the app. The validator allows a missing privacy choice only when `overrides.tiktokPostMode` is `MEDIA_UPLOAD`.
- Photo source is still `PULL_FROM_URL` only, so an unverified media domain cannot post. Download and the hand-posted reminder are the fallback.
- Login and token lifetimes were not re-read; the 2026-10-29 notes for those still stand. Unverified against a page opened on 2026-11-29.

The slideshow schedule form now follows the Direct Post list in the section above for a photo post: creator info is queried on each render, the privacy menu is that list with no default, only Allow Comment is shown and it starts off, commercial disclosure uses the required sentence and the two boxes, Branded content removes Only me, and the consent sentence switches when Branded content is on. A processing note sits above Schedule. Tested in the form and the public-media unit tests. A live `creator_info` call is unverified.

The OAuth redirect is `{origin}/api/connect/tiktok/callback` and the photo prefix to verify is `{media origin}/api/media/tiktok`. Origin is `APP_URL`, else `https://$VERCEL_URL`, else `http://localhost:3000`. Media origin is `MEDIA_PUBLIC_BASE_URL` or that same origin. There is no custom domain. The public product name is `NEXT_PUBLIC_BRAND_NAME`. See `apps/web/src/lib/brand.ts`.

## Re-read 2026-12-14: delete a post (not enabled, fallback)

- Source: https://developers.tiktok.com/doc/content-posting-api-get-started. The Content Posting API documents no delete endpoint.
- TikTok posts are deleted by the owner in TikTok, then marked as removed on the post page.
