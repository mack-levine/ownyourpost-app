Checked: 2026-11-11 (first full read 2026-10-29; re-reads 2026-11-10 and 2026-11-11 are dated below)

Doc URLs read (cited below as [n]):
1. https://developers.facebook.com/docs/threads/get-started
2. https://developers.facebook.com/docs/threads/get-started/long-lived-tokens
3. https://developers.facebook.com/docs/threads/posts
4. https://developers.facebook.com/docs/threads/reference/publishing
5. https://developers.facebook.com/docs/threads/overview
6. https://developers.facebook.com/docs/threads/troubleshooting
7. https://developers.facebook.com/docs/threads/insights
8. https://developers.facebook.com/docs/threads/webhooks
9. https://developers.facebook.com/docs/threads/changelog
10. https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
11. https://developers.secure.facebook.com/community/threads/1009460807526351 (forum)
12. https://developers.secure.facebook.com/community/threads/389774047443929 (forum, via search result; content summarized by search, not opened)

API version current today: Threads Graph API v1.0 (only version referenced in the changelog) [9]. Hosts `graph.threads.net` or `graph.threads.com` (both valid since 2025-06-06) [9].

## Auth flow and scopes/permissions
- Create a Meta app with the Threads use case and use the Threads app ID/secret, not the other generated ones [1].
- OAuth code flow; codes valid 1 hour [1]. Authorize URL (`threads.net/oauth/authorize`): not shown on pages read (unverified).
- Scopes: `threads_basic` (all calls), `threads_content_publish`, `threads_manage_replies`, `threads_read_replies`, `threads_manage_insights` [1]; also `threads_delete`, `threads_location_tagging` [5], `threads_manage_mentions` [8], `threads_share_to_instagram` [9].
- Linked Instagram account no longer required (since 2025-09-23); follower metrics opened to unlinked profiles 2026-01-30 [9].

## Token lifetimes and refresh rules
- Short-lived token: 1 hour [1][2]. Exchange server-side `GET /access_token?grant_type=th_exchange_token` for a 60-day token [2].
- Refresh `GET /refresh_access_token?grant_type=th_refresh_token`; token must be at least 24 h old, unexpired, with `threads_basic`; refresh restarts 60 days [2].
- Permission grants from public profiles last 90 days and are extended 90 days by refresh; private profiles cannot extend and must re-grant [1].

## App review or audit requirements and what is blocked until approved
- Users without an app role can grant permissions only after each permission passes App Review and the app is published [1]. Threads testers (added via App roles) can grant at any time [1].
- Publishing without advanced access: only for Threads testers [3].
- Webhooks: no notifications without Advanced Access; connected business must be verified; non-tech providers need Live mode [8].

## Post types available through the API
- `TEXT`, `IMAGE`, `VIDEO`, `CAROUSEL` (2-20 items) [3][4].
- Extras on container: `reply_to_id`, `quote_post_id`, `poll_attachment`, `link_attachment` (TEXT only), `gif_attachment` (GIPHY only, text-only posts), `text_attachment`, `text_entities` spoilers, `is_spoiler_media`, `is_ghost_post`, `enable_reply_approvals`, `reply_control` (everyone, accounts_you_follow, mentioned_only, parent_post_author_only, followers_only), `allowlisted_country_codes`, `location_id`, `topic_tag`, `crossreshare_to_ig` (Story) [4][9].

## Caption, title, hashtag and mention limits
- Text: 500 characters; emojis count by UTF-8 byte length [3].
- Links: 5 per post max; over that fails with `THREADS_API__LINK_LIMIT_EXCEEDED` since 2025-12-22 [3][9].
- Topic tag: one per post; `topic_tag` 1-50 chars, no periods or ampersands; only first in-text #tag counts [3].
- `alt_text` up to 1000 chars [4]. Mention count limit: not documented (unverified).

## Media specs
- Images: JPEG or PNG, 8 MB max, width 320-1440, aspect up to 10:1, sRGB [3].
- Video: MOV or MP4, 5 minutes max, 1 GB max, 23-60 FPS, aspect 0.01:1 to 10:1 (9:16 recommended) [3]. Codec detail beyond this: not on pages read (unverified).
- Carousel: 2-20 items [3].

## Publish flow
- Container then publish: `POST /{user-id}/threads` -> `POST /{user-id}/threads_publish` with `creation_id`; wait about 30 s on average before publishing [3][4].
- Single call: `auto_publish_text=true` publishes text posts at container creation (since 2025-06-04) [4][9].
- Async status: `GET /{container-id}?fields=status,error_message` -> EXPIRED, ERROR, FINISHED, IN_PROGRESS, PUBLISHED; poll once per minute for up to 5 minutes; containers expire after 24 h [6].
- `error_message` values: FAILED_DOWNLOADING_VIDEO, FAILED_PROCESSING_AUDIO, FAILED_PROCESSING_VIDEO, INVALID_ASPEC_RATIO, INVALID_BIT_RATE, INVALID_DURATION, INVALID_FRAME_RATE, INVALID_AUDIO_CHANNELS, INVALID_AUDIO_CHANNEL_LAYOUT, UNKNOWN [6].
- No chunked upload: media must be at public `image_url`/`video_url` [4].

## Rate limits and how to read remaining quota
- Per profile per 24 h moving window: 250 posts (carousel = 1), 1000 replies, 100 deletes, 500 location searches [5].
- Read `GET /{user-id}/threads_publishing_limit?fields=quota_usage,config,reply_quota_usage,reply_config,delete_quota_usage,delete_config,location_search_quota_usage,location_search_config`; config gives `quota_total`, `quota_duration` (86400) [5].
- Call volume: 4800 x impressions per 24 h (impressions floor 10); CPU time 720000 x impressions, total time 2880000 x impressions [5].

## Native scheduling support
- None: no schedule parameter in the publishing reference [4]. Containers expire in 24 h [6], so create the container close to the scheduled time.

## Analytics fields and delay
- Media `/{media-id}/insights`: views, likes, replies, reposts, quotes, shares [7].
- User `/{user-id}/threads_insights`: views (time series), likes, replies, reposts, quotes, clicks, followers_count, follower_demographics (100+ followers, one breakdown) [7].
- No data before 2024-04-13 (UNIX 1712991600); default range yesterday-today; nested replies excluded [7]. Delay: not stated (unverified).

## Webhooks offered
- `replies` (`threads_read_replies`), `delete` (`threads_delete`), `mentions` (`threads_manage_mentions`), `publish` (`threads_basic`) [8]. Publish webhook added 2025-08-15 [9].
- None delivered for private accounts' media [8].

## Data deletion / deauthorization callback requirements
- Meta-wide rule: Data Deletion Request callback or instructions URL required; signed_request + `{url, confirmation_code}` [10].
- Threads-specific Uninstall and Delete callback URL settings in the Threads use case: not found on pages read (unverified).

## Known failure modes (developer forums)
- Video publish returns "The media with id {container-id} cannot be found" after successful container creation; status check later shows ERROR/UNKNOWN; publishing too early is the usual cause [11][6].
- Containers reported stuck IN_PROGRESS for hours [12] (unverified, summary only).
- Posts with more than 5 links now fail at container creation [3].

## Synthetic-content disclosure
- None documented. No `is_ai_generated` or equivalent on the publishing reference or changelog [4][9].

## Differences from the brief
- Container-then-publish: confirmed, plus single-call text publish via `auto_publish_text` [4].
- Own rolling 24 h limit: confirmed at 250 posts, with separate reply (1000), delete (100) and location search (500) quotas, all readable via `threads_publishing_limit` [5].
- Not in brief: requires its own Threads use case app ID/secret [1]; 90-day permission grant expiry [1]; no Instagram account link required [9]; no synthetic-content flag, unlike Instagram/Facebook/TikTok/YouTube [4].

## Re-read 2026-11-10, before building the connector

Read from Meta's official pages (now under https://developers.facebook.com/documentation/threads). Status of every line below: read in the docs, not yet seen on a real account.

- Hosts: docs now show `graph.threads.com` and `threads.com`; `graph.threads.net` still works. API version v1.0.
- Sign-in: `https://threads.com/oauth/authorize?client_id&redirect_uri&scope&response_type=code&state`. Scopes used: `threads_basic`, `threads_content_publish`. The return address must match a listed one exactly. A cancel returns `error=access_denied`.
- Code exchange: `POST https://graph.threads.com/oauth/access_token` (form: client_id, client_secret, code, grant_type=authorization_code, redirect_uri). The answer's `user_id` is a bare JSON number too large to read exactly, so the connector reads the id from `GET /v1.0/me?fields=id,username` instead.
- Long-lived token: `GET /access_token?grant_type=th_exchange_token`, 60 days. Renew: `GET /refresh_access_token?grant_type=th_refresh_token` once the token is a day old and before it runs out.
- Text post: `POST /v1.0/{user-id}/threads` (`media_type=TEXT`, `text`), check `GET /{container-id}?fields=status,error_message`, then `POST /v1.0/{user-id}/threads_publish` (`creation_id`). If `link_attachment` is left out, the first link in the text becomes the preview card.
- Read back: `GET /v1.0/{media-id}?fields=id,permalink`. Own recent posts: `GET /v1.0/{user-id}/threads?fields=id,text,permalink,timestamp&since&until&limit` (max 100). No idempotency key exists.
- Before app review: the app can post only for accounts added as Threads testers (App roles, Roles, Add People, Threads Tester), who accept under Threads Settings, Account, Website permissions. No Live mode, privacy policy or business verification is needed for that.
- **Unverified, and it matters:** the Threads docs do not say whether a tester's posts made through an unreviewed app are visible to everyone. Meta's general app-modes page says posts made by an app in Development mode are seen only by people with a role on the app; that page is written for Facebook. Check the first real post from a signed-out browser before relying on it.
- Errors: Threads documents no error codes. The connector uses the general Graph API codes (190 token, 4/17 limits, 368 block, 10 and 200-299 permission) and keeps Meta's code on anything it does not recognize.
- Disclosure: an `is_made_with_ai` field exists on the container, default false. The connector never sends it.
- Callbacks: the Threads use case has Uninstall and Delete callback addresses. SentStamp serves both at `/api/connect/threads/removed` (`?kind=delete` for deletion).

## Re-read 2026-11-11, photos and carousels

Read from Meta's official pages on 2026-11-11. The docs now live as Markdown under https://developers.facebook.com/documentation/threads/ (index: https://developers.facebook.com/documentation/threads/llms.txt); the old https://developers.facebook.com/docs/threads/posts address still serves the same text. Status of every line below: read in the docs, tested against SentStamp's fake Threads API only, not yet seen on a real account.

Pages read:
- Posts: https://developers.facebook.com/docs/threads/posts and https://developers.facebook.com/documentation/threads/posts.md
- Publishing reference (`POST /{threads-user-id}/threads`): https://developers.facebook.com/documentation/threads/reference/publishing.md
- Alt text: https://developers.facebook.com/documentation/threads/posts/accessibility.md
- Troubleshooting (container status): https://developers.facebook.com/documentation/threads/troubleshooting.md
- Changelog (newest entry 2026-08-18): https://developers.facebook.com/documentation/threads/changelog.md

What the docs say:
- Single photo: `POST /v1.0/{user-id}/threads` with `media_type=IMAGE`, `image_url` (required for IMAGE), `text` optional. Threads fetches the photo from the address itself, so the address must be reachable from the internet. SentStamp passes the short-lived signed storage address through and never downloads the photo.
- Carousel: one container per item with `is_carousel_item=true` (and `media_type=IMAGE`, `image_url`), then one container with `media_type=CAROUSEL` and `children` set to the item container ids, comma-separated, then `threads_publish` with the carousel container's id. The words go in `text` on the carousel container. The docs do not say whether `text` is allowed on an item container, so SentStamp sends none there.
- Carousel size: at least 2 children, at most 20 images, videos or a mix (20 since the 2024-09-19 changelog entry).
- The docs do not say whether item containers must be FINISHED before the carousel container is made. SentStamp waits for each item to report FINISHED first, then for the carousel container, then publishes.
- Alt text: supported. Field `alt_text` on image and video containers (so on each carousel item), up to 1,000 characters (publishing reference). Not available on text-only posts. Added 2024-08-21 (changelog). The alt text page itself gives no length limit. SentStamp reads it from `overrides.altText`: one string for the first photo, or a list with one string per photo; blank means none.
- Photo specs: JPEG and PNG are the supported formats; 8 MB maximum; aspect ratio limit "10:1"; minimum width 320 "will be scaled up to the minimum if necessary"; maximum width 1440 "will be scaled down to the maximum if necessary"; height varies; sRGB, other colour spaces are converted.
- Waiting: Meta recommends about 30 seconds on average before publishing a container, and checking status once a minute for no more than 5 minutes. Status values: EXPIRED, ERROR, FINISHED, IN_PROGRESS, PUBLISHED. The listed `error_message` values are all video or UNKNOWN; none is specific to photos.
- `is_made_with_ai=true` on a carousel item returns an error (publishing reference). SentStamp never sends that field.

Differences from what the code assumed before:
- The connector refused every post with media (`threads.words_only`). It now posts one photo or a carousel of 2 to 20 photos; a video, alone or in a carousel, is refused with `threads.no_video` and the advice to post it by hand.
- Capabilities had `minWidth: 320` and `maxWidth: 1440` on photos. Threads rescales outside that range rather than refusing, so both are removed: a check there would ask for a re-render nothing needs.
- The 8 MB limit is read as 8,000,000 bytes, the smaller reading. Whether "10:1" also means 1:10 is unverified; capabilities keep 0.1 to 10.
- The connector still checks a container up to 5 times, 2 seconds apart, which is shorter than Meta's advice. A photo still being prepared after that is a "try again shortly" with nothing posted, and the next try makes fresh containers. If real photo posts often hit that, lengthen the wait.
- A photo post with no words cannot be found again by its words after a lost publish answer, so findExisting answers "still unknown" for an empty caption rather than "not there", and the engine does not post it twice.

## Re-read 2026-12-02: post numbers

Pages read: https://developers.facebook.com/docs/threads/insights, https://developers.facebook.com/docs/threads/reference/insights. No last-updated date shown.

- Request: `GET graph.threads.com/v1.0/{media-id}/insights?metric=views,likes,replies,reposts,quotes,shares`. Answer: `{"data":[{"name","period":"lifetime","values":[{"value":N}],"title","description","id"}]}`.
- Needs `threads_basic` and `threads_manage_insights`. SentStamp now asks for `threads_manage_insights` at sign-in; an account connected before must connect again to get any numbers (Threads has no fallback field).
- `views` and `shares` are marked "in development". Replies on a top-level post count all nested replies. Shares are stored as `reposts` + `quotes` + `shares`, only when all three come back.
- No rate figure on these pages.

Status: tested against a doc-shaped fake. Unverified on real Threads.

## Re-read 2026-12-14: delete a post (not enabled, fallback)

- Source: https://developers.facebook.com/docs/threads/posts/delete-posts. `DELETE /{threads-media-id}` needs the `threads_delete` permission, which sign-in does not ask for; 100 deletes per 24 hours.
- No new permission was added, so Threads posts are deleted by the owner in Threads, then marked as removed on the post page.
