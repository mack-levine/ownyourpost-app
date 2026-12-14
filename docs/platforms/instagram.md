Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://developers.facebook.com/docs/instagram-platform/overview
2. https://developers.facebook.com/documentation/instagram-platform/overview.md
3. https://developers.facebook.com/docs/instagram-platform/content-publishing
4. https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
5. https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login (and .md copy at developers.facebook.com/documentation/...)
6. https://developers.facebook.com/docs/instagram-platform/changelog
7. https://developers.facebook.com/docs/graph-api/changelog
8. https://developers.facebook.com/docs/instagram-platform/insights
9. https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights
10. https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights
11. https://developers.facebook.com/docs/instagram-platform/webhooks
12. https://developers.facebook.com/documentation/instagram-platform/webhooks/fields
13. https://developers.facebook.com/docs/graph-api/overview/rate-limiting
14. https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
15. https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/error-codes
16. https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
17. https://developers.facebook.com/community/threads/1970836260493737/ (forum)
18. https://dev.to/alex97po/instagram-container-based-publishing-the-3-step-dance-for-reels-stories-carousels-4e26 (secondary, failure modes only)

API version current today: Graph API v26.0, introduced 2026-07-29; v25.0 available until 2028-07-29 [7]. Instagram Login host is graph.instagram.com; Facebook Login and Unified Login use graph.facebook.com plus rupload.facebook.com for uploads [3][1].

## Auth flow and scopes/permissions
- Three API configurations [1][2]:
  - Unified Login: recommended for new integrations; user logs in with Instagram or Facebook credentials; no Facebook Page required; business portfolio required; token is a Business Integration System User access token; host graph.facebook.com; authorization via Facebook Login for Business. Publishing scopes: `instagram_basic`, `instagram_content_publish` [3].
  - Instagram Login (Business Login for Instagram): no Page required; Instagram User token; host graph.instagram.com. Authorize at `https://www.instagram.com/oauth/authorize`; scopes `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_messages`; insights need `instagram_business_manage_insights` [5][8]. Optional params `force_reauth`, `enable_fb_login` (default true) [5][6].
  - Facebook Login (Facebook Login for Business): Page required; Page access token; scopes `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`, plus `ads_management` and `ads_read` if the user has a Business Manager role on the Page [3].
- Feature gaps: Instagram Login lacks hashtag search, product tagging and partnership ads; all three support publishing, insights, comments, mentions, messaging [1][2].
- Accounts: professional (business or creator) only [1][3]. A Page that requires Page Publishing Authorization cannot publish until PPA is complete [3].

## Token lifetimes and refresh rules
- Instagram Login: auth code valid 1 hour, single use [5]. Short-lived token lifetime not stated on the page (unverified). Exchange server-side via `GET graph.instagram.com/access_token?grant_type=ig_exchange_token` for a 60-day token (`expires_in` 5183944) [5]. Refresh with `GET graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token`; token must be at least 24 hours old, unexpired, and have `instagram_business_basic`; each refresh adds 60 days; tokens not refreshed within 60 days cannot be refreshed [5].
- Facebook Login: short-lived user tokens expire "in hours"; long-lived user token about 60 days; long-lived Page token has no expiration date; exchange via `oauth/access_token?grant_type=fb_exchange_token` server-side [16].
- Unified Login system-user token lifetime: unverified (not stated in [1][2]).

## App review / audit and what is blocked until approved
- Standard Access (default): only users with a role on the app, or accounts you own/manage added in the App Dashboard [1][5].
- Advanced Access: needed to serve professional accounts you do not own or manage; requires App Review and Business Verification [1].
- Blocked until approved: publishing, insights and webhooks for any external customer account [1][5][8].

## Post types available through the API
- Single image, video (as `REELS`), Reels, Stories (`media_type=STORIES`), carousels of up to 20 images/videos, trial reels via `trial_params` with `graduation_strategy` `MANUAL` or `SS_PERFORMANCE` [3][6].
- Reels cannot be carousel items [4]. Shopping tags and filters not supported [3]. Partnership ads label (`branded_content_sponsor_ids` max 2, `is_paid_partnership`) on Facebook Login only [3].

## Caption, title, hashtag and mention limits
- Caption 2200 characters, 30 hashtags, 20 @ tags; caption not supported on carousel children (set on the carousel container) [4].
- `user_tags` (images need x/y 0.0-1.0), `collaborators` up to 3 usernames (feed images, Reels, carousels; not stories), `alt_text` up to 1000 characters on images only (added 2025-03-24) [4][6].

## Media specs
- Feed images: JPEG only (MPO/JPS unsupported), 8 MB max, aspect 4:5 to 1.91:1, width 320-1440 (scaled outside), sRGB [3][4].
- Reels: MOV/MP4, moov atom at front, no edit lists; HEVC or H.264, progressive, closed GOP, 4:2:0; AAC up to 48 kHz, 1-2 channels, 128 kbps; 23-60 FPS; max width 1920; aspect 0.01:1 to 10:1 (9:16 recommended); VBR up to 25 Mbps; 3 s to 15 min; 300 MB max. Cover: JPEG, 8 MB, 9:16 recommended [4].
- Story images: JPEG, 8 MB, 9:16 recommended. Story video: same codecs as Reels, aspect 0.1:1 to 10:1, 3-60 s, 100 MB max [4].
- Carousel: up to 20 items; images cropped to first image's aspect ratio, default 1:1 [3][4].
- Media must be on a publicly reachable URL at publish time unless using resumable upload [3].

## Publish flow
- Container-then-publish: `POST /<IG_ID>/media` (image_url or video_url, media_type) then `POST /<IG_ID>/media_publish` with `creation_id` [3].
- Carousel: create child containers with `is_carousel_item=true`, then a `CAROUSEL` container with `children`, then publish [3].
- Resumable upload: `upload_type=resumable`, then `POST rupload.facebook.com/ig-api-upload/<API_VERSION>/<CONTAINER_ID>` with `offset` and `file_size` headers (local file) or `file_url` header; available only to apps using Facebook Login for Business [3].
- Async processing: poll `GET /<CONTAINER_ID>?fields=status_code` (EXPIRED, ERROR, FINISHED, IN_PROGRESS, PUBLISHED) once per minute, up to 5 minutes [3]. Containers expire after 24 hours; max 400 containers per account per rolling 24 h [4].

## Rate limits and how to read remaining quota
- Publishing: 100 API-published posts per 24-hour moving window, carousels count as one, enforced on `media_publish` [3]. The same page also says "50 published posts" in its carousel section: conflicting, treat 50 as the safe ceiling until confirmed (unverified which is current).
- Read usage: `GET /<IG_ID>/content_publishing_limit` [3]. Error 9 / subcode 2207042 when exceeded [15].
- Call volume: Business Use Case limit, calls per 24 h = 4800 x number of impressions, per app-user pair [1][13]. Read `X-Business-Use-Case-Usage` (call_count, total_cputime, total_time, estimated_time_to_regain_access); throttle error 80002 [13].

## Native scheduling support
- None documented: no schedule parameter on `/media` or `/media_publish` [3][4]; Meta advises apps to enforce the publishing limit themselves "especially for scheduled posts" [3]. Our scheduler must hold the job and call publish at the time.

## Analytics fields and delay
- Media (`/<MEDIA_ID>/insights`): FEED: comments, facebook_views, follows, likes, profile_activity, profile_visits, reach, reposts, saved, shares, total_interactions, views (+ total_* with Facebook Login). REELS: comments, crossposted_views, facebook_views, ig_reels_avg_watch_time, ig_reels_video_view_total_time, likes, reach, reels_skip_rate, reposts, saved, shares, total_interactions, views. STORY: facebook_views, follows, link_clicks, navigation, profile_activity, profile_visits, reach, replies, reposts, shares, total_interactions, views [9]. `impressions` deprecated for media after 2024-07-02 [9].
- Account (`/<IG_ID>/insights`): accounts_engaged, comments, engaged_audience_demographics, follows_and_unfollows, follower_demographics, likes, profile_links_taps, reach, replies, reposts, saves, shares, total_interactions, views; `time_series` or `total_value` [10].
- Delay: up to 48 hours [9][10]. Story metrics only for 24 hours [9]. Media metrics stored up to 2 years [9]. Several metrics need 100+ followers; demographics top 45 only [10]. Story metrics under 5 return error 10 [9].

## Webhooks offered
- Fields: comments, live_comments, mentions, messages and messaging_* family, message_reactions, story_insights [12].
- `story_insights` not available with Instagram Login (Facebook Login or Unified only); insights webhooks unsupported on Instagram Login [9][12].
- No publish-status webhook documented [11]; poll container status instead [3].
- Endpoint must validate signatures, respond promptly, tolerate duplicates [11].

## Data deletion / deauthorization callback requirements
- All Meta apps must tell users how to request deletion; App Dashboard requires either a Data Deletion Request callback URL or an instructions URL [14].
- Callback receives POST `signed_request` (HMAC-SHA256 with app secret), must start deletion and return JSON `{url, confirmation_code}`; non-compliance can disable the app [14].
- Whether [14] applies identically to Instagram Login app IDs, and any Instagram-specific deauthorize callback: unverified (not stated in [5] or [14]).

## Known failure modes (developer forums)
- Feb 25-26, 2026: Reels/video `media_publish` failed with code 100 subcode 2207089 "Carousel Item Cannot Be Published Standalone" though created as REELS; resolved without Meta statement [17].
- 9007 / 2207027 "media is not ready for publishing": publishing before status FINISHED [15][18].
- 2207052 media URI not fetchable; 2207003 download timeout; 2207009 aspect ratio; 2207004 image over 8 MiB; 2207050 restricted account (user must open the Instagram app); 2207051 spam flag [15].
- July 30, 2026: `media_url` omitted on some videos (copyrighted audio, flagged, downloads disabled); fall back to `permalink`/`thumbnail_url` [6].

## Synthetic-content disclosure
- `is_ai_generated` boolean on container creation (added 2026-06-22), available with Facebook Login and Instagram Login; set on the carousel container only, setting it on children errors; field also readable on IG Media [3][4][6].

## Differences from the brief
- Professional accounts only: confirmed [1][3].
- Container-then-publish: confirmed; resumable upload exists but only for Facebook Login for Business apps [3].
- Carousels, Reels, Stories: confirmed; also trial reels; carousel cap 20; Reels not allowed inside carousels [3][4].
- Rolling 24h quota via `content_publishing_limit`: confirmed, but the doc states both 100 and 50 posts [3]. Separate 400 containers / 24 h cap not in the brief [4].
- Insights for business/creator: confirmed; now also on Instagram Login (since 2025-01-21) [6]; `impressions` replaced by `views` [6][10]; insights webhooks unavailable on Instagram Login [9].
- Instagram Login without a Page: yes, supports publishing [1][2]. New point: Meta now recommends "Unified Login" (Instagram or Facebook credentials, no Page, business portfolio required, system-user token) for new integrations [2].
- Synthetic-content flag `is_ai_generated` exists (not in brief) [6].

## Re-read 2026-11-10: what automatic Instagram posting still needs

- Instagram Login flow: `https://www.instagram.com/oauth/authorize`, scopes `instagram_business_basic` and `instagram_business_content_publish`, code exchange at `https://api.instagram.com/oauth/access_token`, 60-day token from `graph.instagram.com/access_token?grant_type=ig_exchange_token`, renewable after a day. Docs examples use v27.0 on `graph.instagram.com`.
- Own accounts need no app review per the docs. Whether posts from an unreviewed app are visible to everyone is not stated: check the first real post signed out.
- Photos only through this API: JPEG, at most 8 MB, shape between 4:5 and 1.91:1, 320 to 1440 wide, at a public address at the moment of posting. SentStamp keeps photos as uploaded, so it first needs to make a JPEG of the right shape for each one. That conversion is the missing piece, and it is why automatic accounts are words-only today.
- The docs disagree on the daily cap (50 or 100); read `content_publishing_limit` at run time.
- Not built as of 2026-11-10.

## Re-read 2026-12-02: built

Pages read: content-publishing, ig-user/media, reference/instagram-media, error-codes, content_publishing_limit, business-login, get-started (Instagram Login), graph-api error-handling and changelog, all under developers.facebook.com/docs.

- Graph API v27.0 (introduced 2026-11-04) is latest. SentStamp uses it on `graph.instagram.com`.
- `GET /v27.0/me?fields=user_id,username` is the account; answers are wrapped in `{"data":[...]}`, and so is the code exchange. `user_id` is the professional account's id used for `/media` and `/media_publish` (implied, not stated outright).
- `quota_total` in `content_publishing_limit` is 50; the publishing page still says 100 elsewhere. SentStamp keeps 50.
- Carousels: the publishing page says up to 20 items, the error page says 2 to 10 (100/2207028). SentStamp sends up to 10.
- The media reference marks `caption` as Facebook Login only, though the same page lists it as public, so posts are not searched for by their words. If even a container's id is lost, a person checks.
- A container's own status says PUBLISHED once it is up. SentStamp uses the container id to settle a lost answer, so nothing is sent twice.
- Meta says polling may take up to 5 minutes; a Reel that is not ready after 40 seconds is finished by later runs.
- Not stated anywhere read: whether posts from an app that is not Live are public; deauthorize and data deletion addresses for Instagram Login; whether an unpublished app needs Instagram testers.

Differences from the 2026-11-10 note: photos are made into JPEGs in the browser at upload, so no conversion step is missing. Shape is checked when the post is saved (4:5 to 1.91:1). Status: tested against a doc-shaped fake. Unverified on real Instagram.

## Re-read 2026-12-02: post numbers

Pages read: https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights, https://developers.facebook.com/docs/instagram-platform/insights, https://developers.facebook.com/docs/instagram-platform/reference/instagram-media. None shows a last-updated date; the reference calls v27.0 the latest.

- Request: `GET graph.instagram.com/v27.0/{media-id}/insights?metric=a,b,c`. Period is always `lifetime` for media. Answer: `{"data":[{"name","period","values":[{"value":N}],"title","description","id"}]}`. Missing data comes back as an empty `data`, not 0.
- Permission with Instagram Login: `instagram_business_basic` plus `instagram_business_manage_insights`. SentStamp now asks for the second one at sign-in. Accounts connected before must connect again to get views, reach, shares and saves.
- Metrics SentStamp reads, valid for feed posts and Reels: `views` (in development), `reach` (estimated), `likes`, `comments`, `shares`, `saved`, `reposts`. Shares are stored as `shares` + `reposts` and only when both come back.
- Without the insights permission, the IG Media fields `like_count` and `comments_count` still need only `instagram_business_basic`. SentStamp falls back to them. `like_count` is left out when the owner hides like counts.
- "Insights data is not available for any media within an Instagram Media album." Whether that covers the carousel itself or only its photos is not stated. SentStamp asks for the carousel's numbers and falls back to `like_count` and `comments_count` if refused.
- Not documented: what one unsupported metric in a list does to the whole call. SentStamp treats any refusal of the list as "use the fallback for this post".
- Delay up to 48 hours; kept 2 years; numbers are organic only (ads excluded).
- No rate figure on these pages. The publishing notes above (Business Use Case limits) still apply.

Difference from docs/spec/metrics.md: the spec mapped Instagram shares to `shares` + `reposts` already; unchanged. Status: tested against a doc-shaped fake. Unverified on real Instagram.

## Re-read 2026-12-03: new apps get Unified login only

Pages read on 2026-12-03 (none shows a last-updated date):

- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/ (overview, get-started, authentication, business-onboarding, permissions)
- https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business
- https://developers.facebook.com/documentation/instagram-platform/content-publishing
- https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case.md (still describes "API setup with Instagram Login"; the dashboard no longer offers it)

What the dashboard showed for app YOUR_META_APP_ID, made that day: "API setup with Instagram login is not available for newer apps. Your app uses API setup with Unified login instead." The Facebook login setup is labelled legacy: "It's the only setup that will get new features" (Unified). Unified login needs the app to belong to a business portfolio, and the docs say that portfolio must be the app's own, separate from the clients'.

How Own Your Post signs in now (verified against the docs only; no real sign-in yet):

- Start: `https://www.facebook.com/v27.0/dialog/oauth` with `client_id` (the Meta app's own ID), `config_id` (a Facebook Login for Business configuration; replaces `scope`, "which should not be used"; not a secret), `redirect_uri`, `response_type=code`, `override_default_response_type=true`, `state`. The docs' template has no version in the path and adds `display=popup&prompt=login`; we redirect the whole page and leave those out.
- Code exchange: `GET https://graph.facebook.com/v27.0/oauth/access_token` with `client_id`, `client_secret`, `redirect_uri`, `code`. Returns a business integration system user token for the portfolio the owner picked. With the configuration's expiry set to never, it has no end date ("Defaults to never expire"). Not renewed; when it stops working, the owner connects again.
- Accounts: `GET /v27.0/me/assigned_instagram_accounts?fields=id,username`. Each `id` is the IG professional account ID used for publishing. `/me?fields=client_business_id` gives the portfolio; kept when present.
- Publishing: the same container flow (`/<IG_ID>/media`, `/<IG_ID>/media_publish`, `status_code`) on `graph.facebook.com`. The page's carousel and Reels examples still show graph.instagram.com, which conflicts with its own host table; we follow the table.
- Permissions in the configuration: `instagram_basic`, `instagram_content_publish`, and `instagram_manage_insights` for post numbers (the docs say it can be added under Edit permissions). The default configuration also lists ads and messaging permissions Own Your Post does not use.
- Testing while unpublished: the account is added as an Instagram Tester and accepts on Instagram on the web (Settings, Website permissions, Apps and websites, Tester Invites). Login for Business: "the tester must have a role on the app and full control of the client business."
- Owner picks the portfolio and its Instagram accounts at sign-in; no Facebook Page is needed.

Differences from what we built on 2026-12-02: host graph.facebook.com instead of graph.instagram.com; Meta app ID and secret instead of the Instagram app ID and secret; a configuration ID; a token with no end date instead of a 60-day token; `instagram_*` permission names instead of `instagram_business_*`.

Not stated anywhere read: a deauthorize or data deletion callback for Unified login (The owner removes the app in Business Settings, Integrations, Connected apps; the token then fails and the account asks to be connected again); whether the Instagram Login removal route still receives anything. Unverified: the exact error Meta gives a revoked system user token (we treat code 190 as disconnected, as before).

## Re-read 2026-12-14: delete a post (not enabled, fallback)

- Source: https://developers.facebook.com/docs/instagram-platform/reference/instagram-media. A DELETE exists but "This api only supports Instagram API with Facebook login only" and needs `instagram_manage_contents`. Own Your Post connects with Instagram Login.
- So Instagram posts are deleted by the owner in Instagram, then marked as removed on the post page. Meta: no browser automation.
