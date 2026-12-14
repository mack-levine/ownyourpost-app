Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://developers.facebook.com/docs/graph-api/changelog
2. https://developers.facebook.com/docs/pages-api/overview
3. https://developers.facebook.com/docs/pages-api/posts
4. https://developers.facebook.com/docs/graph-api/reference/page/photos/
5. https://developers.facebook.com/docs/graph-api/reference/page/videos/
6. https://developers.facebook.com/docs/video-api/guides/publishing
7. https://developers.facebook.com/docs/video-api/guides/reels-publishing
8. https://developers.facebook.com/docs/page-stories-api
9. https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
10. https://developers.facebook.com/docs/graph-api/overview/rate-limiting
11. https://developers.facebook.com/docs/graph-api/reference/v26.0/insights
12. https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics
13. https://developers.facebook.com/docs/graph-api/webhooks/reference/page
14. https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
15. https://developers.facebook.com/docs/instagram-platform/content-publishing
16. https://developers.facebook.com/docs/threads/get-started
17. https://developers.secure.facebook.com/community/threads/808129120972706 (forum)
18. https://developers.facebook.com/docs/instagram-platform/overview

API version current today: Graph API v26.0 (introduced 2026-07-29); v25.0 until 2028-07-29; v24.0 until 2028-02-18 [1]. Video publish endpoint example uses `graph-video.facebook.com/v26.0` [6].

## Auth flow and scopes/permissions
- Facebook Login for Business returns a User token; call `/me/accounts` to get each Page ID and Page access token; store per Page and let the user choose [2].
- Publishing (feed/photos): Page token from a user with CREATE_CONTENT (feed guide also lists MANAGE, MODERATE) plus `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`; feed guide also lists `pages_manage_engagement`, `pages_read_user_engagement`; add `publish_video` for video [3][4].
- Reels, videos, stories: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`; `business_management` too when using a business system user [5][7][8].
- Insights: `read_insights` + `pages_read_engagement`, ANALYZE task [11]. Webhooks: `pages_manage_metadata` granted by a MODERATE admin [13].

## Token lifetimes and refresh rules
- Short-lived User/Page tokens expire "in hours" (exact figure not given) [9].
- Long-lived User token about 60 days (`expires_in` 5183944); exchange server-side via `oauth/access_token?grant_type=fb_exchange_token` [9].
- Long-lived Page token (from a long-lived User token) has no expiration date; requester must have a role on the Page [9]. Invalidation conditions (password change, role removal, app removal) are on a separate page: unverified here.
- An expired token cannot be exchanged; user must log in again [9].

## App review or audit requirements and what is blocked until approved
- "All Page-related permissions and features" need App Review before a Live app can use them; Development mode only works for users with an app role [2].
- Business-type apps have no modes; permissions need Advanced Access before non-role users can grant them [2].
- Business Verification: required for Advanced Access on the Instagram side [18]; for Pages permissions specifically, unverified (not stated in [2]).
- Blocked until approved: posting to any customer Page whose admins lack an app role [2].

## Post types available through the API
- Text and link posts: `POST /{page_id}/feed` with `message`, `link` [3].
- Photo: `POST /{page_id}/photos`; multi-photo: upload with `published=false` (or `temporary=true`) then `/feed` with `attached_media[n]={"media_fbid":...}` [4].
- Video: `/{page_id}/videos` with Resumable Upload API file handle [5][6].
- Reels: `/{page_id}/video_reels` [7]. Stories: `/{page_id}/photo_stories`, `/{page_id}/video_stories` [8].
- Edit only posts created by the same app; delete via `DELETE /{post_id}` [3].

## Caption, title, hashtag and mention limits
- Feed `message` length limit: not stated in [3] (unverified). Video `title`/`description` are UTF-8, no length stated [5]. No hashtag or mention caps documented (unverified).
- Photo `alt_text_custom` supported [4].

## Media specs
- Photos (feed and stories): JPEG, BMP, PNG, GIF, TIFF; 10 MB max; PNG under 1 MB recommended; location metadata stripped [4][8].
- Reels: MP4 recommended; 9:16; 1080x1920 recommended, 540x960 min; 24-60 fps; 3-90 s; H.264/H.265 (VP9, AV1 also); AAC-LC 48 kHz stereo 128 kbps+; file size not specified [7].
- Video stories: same as Reels plus fixed frame rate, progressive, 4:2:0, closed GOP 2-5 s; max 60 s as a story [8].
- Non-Reel Page video: size and duration caps not stated on the current pages [5][6] (unverified; older third-party copies cite other figures).
- Hosted files: must allow `facebookexternalhit/1.1` in robots.txt; fbcdn URLs rejected [7][8].

## Publish flow
- Text/link/photo: single call [3][4].
- Non-Reel video: `POST /{APP_ID}/uploads` (session) then `POST /upload:<id>` with `file_offset` to get handle `h`, then `POST /{page_id}/videos` with `fbuploader_video_file_chunk`; resume via `GET /upload:<id>` [6]. Legacy chunked `upload_phase` start/transfer/finish/cancel also documented [5].
- Reels: `upload_phase=start` -> upload to `rupload.facebook.com/video-upload/{video_id}` (`offset`, `file_size`, or `file_url`) -> `upload_phase=finish` with `video_state` DRAFT/SCHEDULED/PUBLISHED [7]. Poll `GET /{video_id}?fields=status` (uploading_phase, processing_phase, publishing_phase, `video_status`) [7].
- Stories: photo uploaded unpublished then `/photo_stories`; video start/upload/finish on `/video_stories` [8].
- Unpublished photos are deleted after about 24 hours if not published [4].

## Rate limits and how to read remaining quota
- Reels: 30 API-published posts per Page per 24-hour moving window [7].
- Pages BUC: calls per 24 h = 4800 x engaged users; read `X-Business-Use-Case-Usage` (call_count, total_cputime, total_time, estimated_time_to_regain_access); throttle code 80001 [10].
- App-level: 200 x daily users per hour; read `X-App-Usage`; codes 4, 17, 32, 613 [10].
- No feed-post count cap documented in [3] (unverified).

## Native scheduling support
- Yes. Feed/photo: `published=false` + `scheduled_publish_time` (UNIX, ISO 8601 or strtotime string), 10 minutes to 30 days ahead [3][4]; multi-photo adds `unpublished_content_type=SCHEDULED` [4].
- Video: `scheduled_publish_time` 10 minutes to 6 months [5].
- Reels: `video_state=SCHEDULED`, more than 10 minutes and within 29 days [7].
- Stories: no scheduling parameter documented [8].
- Publication of a scheduled post shows in the `feed` webhook `is_published` property [13].

## Analytics fields and delay
- Page: `page_impressions_unique` (deprecated above v25), `page_post_engagements`, `page_follows`, `page_views_total`, `page_media_view` (breakdowns is_from_ads, is_from_followers) [11].
- Post: `post_impressions` (deprecated above v25), `post_reactions_by_type_total`, `post_clicks`, `post_video_views` [11].
- Delay: most metrics update once every 24 hours; some several times a day [11]. Last 2 years only; 90 days per since/until query; Pages need 100+ likes; demographics need 100+ people [11].
- Deprecations: Meta's deprecated-metrics page lists a 2025-11-15 wave (e.g. `page_fans` -> `page_follows`) and the insights reference says many metrics are removed for all versions by 2026-06-15 [11][12]. Exact list per date: check [12] at build time.

## Webhooks offered
- Page fields: `feed` (incl. `is_published` for scheduled posts), `videos` (encoding status), `live_videos`, `mention`, `ratings`, `messages` and messaging_*, `group_feed`, `leadgen`, profile fields [13].

## Data deletion / deauthorization callback requirements
- Must provide a Data Deletion Request callback URL or an instructions URL in App Dashboard; callback gets `signed_request`, returns `{url, confirmation_code}`; non-compliance can get the app disabled [14].
- Deauthorize callback URL: not documented in pages read (unverified; third-party sources describe a signed_request POST on app removal).

## Known failure modes (developer forums)
- App review rejected because reviewer's test posts returned code 200 "permissions not available" for `pages_read_engagement`/`pages_manage_posts` though the token debugger showed them; no resolution posted [17]. Test the reviewer path end to end before submitting.
- Scheduling ignored when `published` is left true (secondary source, unverified): https://zernio.com/blog/schedule-facebook-posts-via-api
- Hosted media rejected when robots.txt blocks `facebookexternalhit/1.1` or URL is on fbcdn [7][8].

## Synthetic-content disclosure
- `is_ai_generated` boolean on Reels (default false) and on video stories at the finish step [7][8]. No such field documented for feed posts, photos or non-Reel videos [3][4][5].

## Differences from the brief
- Native `scheduled_publish_time`: confirmed, but windows differ by type: feed/photo 10 min-30 days, Reels 10 min-29 days, video 10 min-6 months, stories none [3][5][7][8].
- Page permissions need App Review: confirmed for all Page permissions and features [2].
- Same Meta app covers Instagram: true only for Instagram via Facebook Login for Business (Page token + `instagram_content_publish`) [15]. Instagram Login and Unified Login are separate configurations [18]; Threads requires its own Threads use case app ID and secret [16].
- Not in brief: Reels cap of 30 per Page per 24 h [7]; Page insights metric removals through 2026 [11][12]; synthetic-content flag on Reels/stories [7][8].

## Re-read 2026-11-10: why SentStamp does not post to Pages itself yet

- Graph API docs now name v27.0 as latest (the changelog table still stops at v26.0).
- An unreviewed app may publish to a Page run by someone with a role on the app. But: "Any data generated while an app is in Development mode, such as test posts, can only be seen by role users. However, that data will be visible to non-role users once the app is switched to Live mode." (https://developers.facebook.com/docs/development/build-and-test/app-modes)
- Live mode needs a privacy policy address, terms of service address, a data deletion address or callback, an app icon and a category. Legal text is the owner's to approve, and SentStamp has no domain yet.
- So a Page connector built today would report "posted" for posts the public cannot see. Not built. Resume when the privacy policy and terms exist at a public address. Whether a Live, unreviewed app then posts publicly for role users is not stated in the docs: test it first.

## Re-read 2026-12-02: built, with a Live-mode gate

Pages read: reels-publishing, page/photos, pages-api/posts, reference/video, get-long-lived, manual-flow, data-deletion-callback, app-modes, all under developers.facebook.com/docs.

- Graph API v27.0. Dialog `https://www.facebook.com/v27.0/dialog/oauth`; code exchange and `fb_exchange_token` at `graph.facebook.com/v27.0/oauth/access_token`; Page tokens from `/me/accounts`. Scopes used: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
- One photo: `POST /{page}/photos` with `url`, `caption` (`message` is deprecated there), `alt_text_custom`; answers `{id, post_id}`. Several: each with `published=false`, then `/feed` with `attached_media[n]`.
- Reel: start, `rupload.facebook.com/video-upload/v27.0/{id}` with `file_url`, finish with `video_state=PUBLISHED`; status by `fields=status`. Finish returns only `{"success":true}`; whether it can be repeated is not stated. A Reel being prepared may not be listed, and two posts may share their words, so a lost answer on any Page post goes to a person.
- Long-lived Page tokens have no expiration date, says the page.
- Still true: an app in Development mode posts only for people with a role on it to see. So the setup screen will not save Facebook's credentials until the operator ticks that the app is Live. Whether an unreviewed Live app's posts are public is still not stated: check the first post signed out.

This replaces the 2026-11-10 "not built" note: the privacy policy and terms now have public addresses (drafts, awaiting a lawyer). Status: tested against a doc-shaped fake. Unverified on real Facebook.

## Re-read 2026-12-02: post numbers

Pages read: https://developers.facebook.com/docs/graph-api/reference/v27.0/insights, https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics, https://developers.facebook.com/docs/graph-api/reference/pagepost/, https://developers.facebook.com/docs/graph-api/reference/object/reactions/, https://developers.facebook.com/docs/graph-api/reference/object/comments/, https://developers.facebook.com/docs/graph-api/reference/page-post/insights/, https://developers.facebook.com/docs/graph-api/reference/video/video_insights/. No last-updated dates shown.

- Post insights: `GET /v27.0/{page-post-id}/insights?metric=post_media_view,post_total_media_view_unique`, both `lifetime`. Needs `read_insights` and `pages_read_engagement`, and a person who can do the ANALYZE task. SentStamp now asks for `read_insights` at sign-in; Pages connected before must connect again to get views and reach.
- `post_impressions*` was deprecated on 2025-11-15 (use `post_media_view`) and the `_unique` variants on 2025-06-15 (use `post_total_media_view_unique`). The v27 page still lists them with "Deprecated above v25". SentStamp does not use them.
- Likes, comments, shares come from the post itself with `pages_read_engagement` (already asked for): `reactions.summary(total_count)` (every reaction type, which matches our "likes"), `comments` with `summary` `total_count` and `filter=stream` (replies included, like Instagram's count), and `shares.count`. Requested in one call by field expansion; the exact `.limit(0).summary(...)` expansion syntax is not on these pages (unverified).
- `shares` is not returned at all on some posts. SentStamp leaves shares missing then, and does not write 0.
- Reels: "This endpoint does not return Reels." A Reel's views and reach are on `/{video-id}/video_insights` (`blue_reels_play_count`, `post_impressions_unique`), which needs `pages_manage_engagement` as well. SentStamp does not ask for that permission, so for Reels it reads only reactions and comments on the video, and that video-node shape is unverified.
- Rate: error 80001 "too many calls to this Page account". No figures. Most metrics update once a day; last 2 years only.

Status: tested against a doc-shaped fake. Unverified on real Facebook.

## Re-read 2026-12-14: delete a Page post (enabled, not Reels)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057). Meta: API calls only, one post per human click, no bulk, nothing automatic.

- Source: https://developers.facebook.com/docs/pages-api/posts ("send a DELETE request to the /page_post_id endpoint"; success `{"success": true}`).
- Permission: https://developers.facebook.com/docs/permissions says `pages_manage_posts` "allows your app to create, edit and delete your Page posts". Already asked for; no new permission.
- Any refusal is shown, even code 100 subcode 33 ("does not exist"): Graph gives that answer for a missing permission too, so it is not taken as deleted. The owner checks on Facebook and presses Mark as removed.
- Reels (a bare video id) are not deleted through the API: the Video reference (https://developers.facebook.com/docs/graph-api/reference/video/) has no Deleting section. The owner deletes a Reel on Facebook and presses Mark as removed.
