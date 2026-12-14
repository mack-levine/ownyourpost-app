Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://developers.pinterest.com/docs/key-concepts/access-tiers/
2. https://developers.pinterest.com/docs/reference/rate-limits/
3. https://developers.pinterest.com/docs/getting-started/set-up-authentication-and-authorization/
4. https://developers.pinterest.com/docs/work-with-organic-content-and-users/create-boards-and-pins/
5. https://raw.githubusercontent.com/pinterest/api-description/main/v5/openapi.json (official v5 OpenAPI spec; `info.version` 5.28.0; repo last commit 2026-06-04 per https://api.github.com/repos/pinterest/api-description/commits)
6. https://help.pinterest.com/en/business/article/pinterest-product-specs
7. https://policy.pinterest.com/en/developer-guidelines
8. https://community.pinterest.biz/t/pinterest-developer-monthly-newsletter-june-2026/47488 (official newsletter on Pinterest's forum)
9. https://community.pinterest.biz/t/pinterest-developer-monthly-newsletter-september-2026/51460 (official newsletter)
10. https://community.pinterest.biz/t/understanding-the-pinner-data-access-denied-access-error/51738 (staff post + thread)
11. https://community.pinterest.biz/t/401-unauthorized-on-v5-pin-creation-with-video-id-but-image-url-works/39679 (forum)
12. https://community.pinterest.biz/t/stuck-in-trial-mode-pins-not-showing-publicly/44410 (forum)
13. https://community.pinterest.biz/t/i-have-a-succeeded-media-id-but-the-pinterest-tells-me-the-media-id-you-are-trying-to-use-has-not-been-uploaded/25758 (forum)
14. https://community.pinterest.biz/t/code-2787-message-sorry-something-went-wrong-on-our-end/49734 (forum)
15. https://community.pinterest.biz/t/your-application-consumer-type-is-not-supported-please-contact-support/39321 (forum)

Forum threads 11-15 were seen only as search-result summaries, not opened (unverified detail).

API version current today: Pinterest REST API v5, base `https://api.pinterest.com/v5` (sandbox `https://api-sandbox.pinterest.com/v5`) [3]. Latest published spec version 5.28.0 [5]; whether a newer minor version is live on the docs site: unverified (the docs reference pages are client-rendered and could not be read as text). The changelog page URL tried (`/docs/new/changelog/`) returned 404; newsletters point to "the API v5 changelog on GitHub" [9].

## Auth flow and scopes
- OAuth 2.0 authorization code: redirect to `https://www.pinterest.com/oauth/` with `client_id`, `redirect_uri`, `response_type=code`, `scope`, optional `state`; exchange at `POST https://api.pinterest.com/v5/oauth/token` with HTTP Basic (client id/secret), `grant_type=authorization_code` [3].
- Scopes are `{entity}:read|write`, entities `ads, billing, biz_access, boards, catalogs, pins, user_accounts`; secret variants `boards:read_secret`, `boards:write_secret`, `pins:read_secret`, `pins:write_secret` [3].
- `POST /pins` requires `boards:read boards:write pins:read pins:write` [5]. Add `user_accounts:read` for profile/analytics [3][5].
- PKCE: not mentioned in the auth guide [3] (unverified whether supported).
- Client-credentials grant exists (token prefix `pinc`, acts as app owner only, needs 2FA) [3]; not usable for posting on behalf of customers.
- Only OAuth tokens allowed; collecting Pinterest credentials or session cookies is prohibited and is a Standard-access denial reason [1][7].

## Token lifetimes and refresh rules
- Access token `expires_in` 2,592,000 s (30 days) [3].
- Continuous refresh token: 60 days (`refresh_token_expires_in` 5,184,000), refreshable indefinitely; default for apps created on/after 2025-09-25 [3][5].
- Apps created before 2025-09-25 must send `continuous_refresh=true`; the legacy 365-day hard-limit refresh token is no longer supported [3][5].
- Refresh the access token within 30 days, and refresh again before 60 days to keep the refresh token alive; after expiry, rerun the full OAuth flow [3].

## App review / access tiers and what is blocked until approved
- Trial (granted on app approval): Pins and boards created are Sandbox entities visible only to their creator; daily per-app rate limits [1][2]. Effectively no public publishing until Standard.
- Standard: required for real publishing; apply via My apps > Upgrade with a video demo that shows the full OAuth flow and a live Pinterest action (Postman/terminal recordings accepted; required even if you are the only user) [1].
- Trial denial reasons: privacy policy not public/not on your domain, vague app description [1]. Standard denial reasons: demo missing OAuth flow, non-OAuth credential collection, wireframes instead of live integration [1].
- Timeline: "reviewed regularly"; allow a few days; decision by email; appeals via Help Center ticket [1].
- New 2026 restriction: apps registered on/after 2026-09-14 can get HTTP 403 `PINNER_DATA_ACCESS_DENIED` on Get board, List Pins on board, List board sections, List Pins on board section, Get Pin [1][4][10]. Staff says business accounts reading their own boards/Pins are exempt; a Pinterest rep in the thread said personal accounts lose this access and the fix is converting to a business account; one developer also reports 403 on `GET /v5/boards` and `GET /v5/pins` for personal accounts (unresolved) [10]. Treat as non-retryable [10].

## Post types available through the API
- Organic Pin `media_source.source_type`: `image_url`, `image_base64`, `multiple_image_urls`, `multiple_image_base64` (carousel), `video_id`; `pin_url` (product Pin) is beta-only [5].
- Guide states "recently simplified our organic Pin formats to image or video Pins" [4]; carousel source types still exist in the spec [5] (whether organic carousels still render as carousels: unverified).
- `is_standard=false` (simplified Pin) is beta-only [5]. `sponsor_id` (paid partnership) is closed beta [5].
- Max 2,000 boards and 200,000 Pins per account [4].

## Caption / title / hashtag / mention limits
- `title` max 100, `description` max 800, `alt_text` max 500, `link` max 2,048 [5]. Help center: title up to 100 chars (first 40 shown in feed, 30 for CJK); description up to 800, not shown in home/search feed [6].
- Counting unit: "characters"; whether code points or UTF-16 units: unverified.
- Hashtags/mentions: no dedicated API field or rule in the spec [5] (unverified whether `#` text or `@` mentions render as links).

## Media specs
- API image content types for base64: `image/jpeg`, `image/png` [5].
- Help center (organic): image PNG/JPEG, max 20 MB (desktop) / 32 MB (in-app), recommended 2:3 (1000x1500); ratios taller than 2:3 may be cut off [6].
- Video: .mp4/.mov/.m4v, H.264 or H.265, up to 2 GB, 4 s to 15 min; aspect between 1:2 and 1.91:1, recommended 1:1, 2:3, 4:5, 9:16 [6]. API upload accepts .mp4/.mov/.m4v [4].
- Carousel: 2 to 5 images [5][6]; PNG/JPEG, 20 MB per image, 1:1 or 2:3 [6].
- Video cover: `cover_image_url`, `cover_image_data` (base64), or `cover_image_key_frame_time` [5]; guide says a valid cover image URL is required to avoid 400 [4].

## Publish flow
- Image: single call `POST /v5/pins` with `media_source` (URL or base64) [4][5].
- Video (async): (1) `POST /v5/media` `{"media_type":"video"}` returns `media_id`, `upload_url`, `upload_parameters`; (2) multipart POST file + all `upload_parameters` to `upload_url` (no Bearer), expect 204; (3) poll `GET /v5/media/{media_id}` until `succeeded` (states `registered, processing, succeeded, failed`); (4) `POST /v5/pins` with `source_type: video_id` [4][5]. `creative_type` may read REGULAR until video processing ends [4].
- Pin creation endpoint is "intended solely for publishing new content created by the user"; saving others' content should use the Save button [5].

## Rate limits and how to read remaining quota
- Trial: 1,000 requests/day for all calls; Standard: 100 requests/second per user per app [2].
- Category limits (Trial per day per app / Standard per minute per user per app): `org_write` 300 / 100; `org_read` 1,000 / 1,000; `org_analytics` 1,000 / 60 [2]. `POST /pins` is in `org_write` [5].
- Headers: `x-ratelimit-limit` (example `100, 100;w=1, 1000;w=60`), `x-ratelimit-remaining`, `x-ratelimit-reset` [2]. 429 is listed as a response code in the spec [5]; retry semantics not documented [2].
- Limits "subject to change without notice"; increases via API Technical Support request [2].

## Native scheduling support
- None. `PinCreate` has no publish-time field [5]. Developer guidelines allow scheduling only if "the end user must choose each Pin to be published"; features that auto-initiate actions without the user considering each action are prohibited [7].

## Analytics fields available and delay
- `GET /v5/pins/{pin_id}/analytics` (Pins owned by the token user or on shared group boards; Business Access via `ad_account_id`) [5].
- `start_date` cannot be more than 90 days back; `app_types` ALL/MOBILE/TABLET/WEB; `split_field` NO_SPLIT/APP_TYPE [5].
- Metric types: IMPRESSION, OUTBOUND_CLICK, PIN_CLICK, SAVE, SAVE_RATE, TOTAL_COMMENTS, TOTAL_REACTIONS, USER_FOLLOW, PROFILE_VISIT, VIDEO_MRC_VIEW, VIDEO_10S_VIEW, QUARTILE_95_PERCENT_VIEW, VIDEO_V50_WATCH_TIME, VIDEO_START, VIDEO_AVG_WATCH_TIME [5]. Response holds `daily_metrics`, `summary_metrics`, `lifetime_metrics` [5].
- Data delay/freshness: not documented in sources read (unverified).

## Webhooks
- No webhook/subscription endpoints in the v5 spec paths [5]. Poll instead.

## Data deletion / deauthorization requirements
- Guidelines: "you may not store any information accessed through any Pinterest Materials including the API"; call the API each time instead [7]. This bars caching Pinterest-sourced data (your own drafts/media are not Pinterest data).
- No explicit deauthorization callback or deletion deadline in the guidelines read [7] (unverified whether one exists elsewhere).
- Using Pinterest Materials to train models is restricted unless expressly permitted [7].

## Known failure modes (forums)
- Trial Pins succeed but are invisible to everyone else (Sandbox) [1][12].
- Video Pin without `cover_image_url` can return 401 instead of 400 [11].
- `media_id` shows `succeeded` but Pin create says media not uploaded [13].
- 400 code 2787 "Something went wrong on our end" on Pin create, reported by several users Aug 2026 [14].
- "Consumer type is not supported" (code 3) when using a production token against sandbox or vice versa [15].
- `PINNER_DATA_ACCESS_DENIED` for apps registered after 2026-09-14 [10].

## Synthetic-content disclosure field
- `PinCreate.ai_disclosures` (optional object) with required `values` array of enum `AI_MODIFIED` and/or `SYNTHETIC_PERFORMER`; also on Update Pin (`AiDisclosuresUpdate`), returned on List/Get Pin [5][8].
- Behavior per newsletter: `SYNTHETIC_PERFORMER` shows a synthetic-person label to New York users and a "modified" label elsewhere; `AI_MODIFIED` shows the "modified" label to everyone; if omitted, Pinterest may still apply its own detected label [8]. Newsletter frames it as for ad creatives; the field sits on the organic `PinCreate` schema [5][8]. Whether it is honored on non-promoted Pins: unverified.
- Separate field `PinMediaSourcePinURL.is_affiliate_link` (FTC affiliate disclosure, beta) [5].
- Owner policy note: leave `ai_disclosures` unset by default; if a platform forces disclosure, stop and ask.

## Differences from the brief
- Brief: "trial access has tight limits until standard access approved." Confirmed, and stricter than "tight limits": Trial Pins are Sandbox-only and visible only to the creator, so Trial cannot publish to real audiences at all [1]. Trial = 1,000 calls/day total, 300 `org_write`/day per app [2].
- New since brief: apps registered on/after 2026-09-14 hit `PINNER_DATA_ACCESS_DENIED` on board/Pin reads unless the account is a business account or Pinterest grants Pinner-data access [10]. Plan v1 as business-accounts-only.
- New: continuous refresh tokens (60-day, rolling) replaced the 365-day hard limit [3].
- New: `ai_disclosures` field exists on Pin create [5][8].
- Organic formats "simplified to image or video Pins" [4]; carousel support for organic Pins is uncertain.
- Data storage rule is strict: no storing Pinterest API data [7].

## Re-read 2026-12-14: delete a Pin (enabled)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: the official OpenAPI spec, https://raw.githubusercontent.com/pinterest/api-description/main/v5/openapi.yaml (the developers.pinterest.com page renders empty without a browser).
- Call: `DELETE /v5/pins/{pin_id}`, scopes `boards:read`, `boards:write`, `pins:read`, `pins:write` (already asked for). 204 on success; 404 counts as already gone; 429 is the rate limit.

## Post numbers (read 2026-12-14)

- Source: https://developers.pinterest.com/docs/api/v5/pins-analytics, read 2026-12-14 in a browser (the page needs JavaScript; the plain fetch got an empty shell).
- `GET /v5/pins/{pin_id}/analytics`, scopes `boards:read` and `pins:read` (sign-in already asks for both). Rate-limit category `org_analytics`.
- Required: `start_date` (UTC, YYYY-MM-DD, no more than 90 days back), `end_date` (no more than 90 days after start), `metric_types`. Standard Pin types: IMPRESSION, OUTBOUND_CLICK, PIN_CLICK, SAVE, SAVE_RATE, TOTAL_COMMENTS, TOTAL_REACTIONS, USER_FOLLOW, PROFILE_VISIT.
- The answer is keyed by app type ("ALL" when not split); each has `summary_metrics` for the range, `lifetime_metrics` (TOTAL_COMMENTS, TOTAL_REACTIONS) and `daily_metrics`.
- Pins created before 2023-03-20 have lifetime numbers only for video and Idea Pins.
- Own Your Post asks for the last 90 days, reads a Pin only while it is under 89 days old (last read at 86 days) so the range always covers its whole life, and saves views = IMPRESSION, saves = SAVE (summary), comments = TOTAL_COMMENTS, likes = TOTAL_REACTIONS (lifetime). A Pin that answers 404 gives no numbers.
- Unverified: whether a non-business Pinterest account gets analytics. Tested against a fake only.
