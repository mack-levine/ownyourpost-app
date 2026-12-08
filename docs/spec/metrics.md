# Metrics

Draft 0.1, 2026-10-30. Status: unverified. Nothing here has been run against a real platform account.

Update 2026-12-02: post numbers for Instagram, Facebook Pages, Threads and Bluesky are built (migration 0039, `packages/engine/src/results.ts`), for posts SentStamp sent itself, on the section 5 base schedule. Fields re-read that day are in each platform file under "post numbers"; where they differ from the tables below, the platform files win (Facebook likes, comments and shares come from the post's `reactions`, `comments` and `shares` fields; Bluesky reads `app.bsky.feed.getPosts`, and `bookmarkCount` maps to saves). Stored: likes, comments, shares, views, saves, reach. Not stored yet: link clicks, profile visits, follows, watch time, account metrics. Tables it relies on: `metrics_snapshots`, `account_metrics_daily`, `raw_api_responses`, `links`, `link_clicks` in [supabase/migrations/0001_init.sql](../../supabase/migrations/0001_init.sql).

## Sources and citation keys

Platform files (research checked 2026-10-29):

| Key | File |
|---|---|
| [IG] | [docs/platforms/instagram.md](../platforms/instagram.md) |
| [FB] | [docs/platforms/facebook-pages.md](../platforms/facebook-pages.md) |
| [TH] | [docs/platforms/threads.md](../platforms/threads.md) |
| [TT] | [docs/platforms/tiktok.md](../platforms/tiktok.md) |
| [YT] | [docs/platforms/youtube.md](../platforms/youtube.md) |
| [PI] | [docs/platforms/pinterest.md](../platforms/pinterest.md) |
| [LI] | [docs/platforms/linkedin.md](../platforms/linkedin.md) |
| [X] | [docs/platforms/x.md](../platforms/x.md) |
| [BS] | [docs/platforms/bluesky.md](../platforms/bluesky.md) |
| [GBP] | [docs/platforms/google-business-profile.md](../platforms/google-business-profile.md) |
| [ARP] | [docs/platforms](../platforms) |

Official docs checked on 2026-10-30 for this spec:

| Key | URL | What it settled |
|---|---|---|
| [W1] | https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights | Instagram media metric definitions and media types; 48 h delay; 2-year storage |
| [W2] | https://developers.facebook.com/docs/instagram-platform/api-reference/instagram-user/insights | Instagram account metrics; no profile-views or website-click metric; `followers_count` not on this page |
| [W3] | https://developers.facebook.com/docs/graph-api/reference/v26.0/insights | Facebook Page and post metrics current in v26.0, and which are deprecated |
| [W4] | https://developers.facebook.com/docs/threads/insights | Threads definitions; user `views` means profile views; `clicks` is per `link_url` |
| [W5] | https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info | TikTok `follower_count` and other stats fields |
| [W6] | https://developers.google.com/youtube/analytics/metrics | YouTube Analytics metric names; no reach or link-click metric |
| [W7] | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics | LinkedIn org share statistics fields; per-share queries are lifetime only |

"unverified" in a cell means the field name or its meaning was not confirmed in any source above.

## 1. Canonical metrics

Every value we store or show carries one of these names. A platform field maps to a name only if it measures the same thing. Counts are lifetime totals for the post at the moment of the snapshot unless stated.

| Canonical metric | Exact definition | Unit |
|---|---|---|
| `views` | Times the post's content was played or displayed, counting repeats by the same person, with no minimum watch time. | count |
| `reach` | Unique accounts that saw the post at least once. Platform estimates are accepted when the platform labels the metric as unique accounts. | count |
| `impressions` | Times the post appeared on a screen, counting repeats. Used where the platform counts on-screen appearances and does not use "played or displayed". | count |
| `likes` | One-tap reactions on the post, all reaction types summed (Facebook love, haha and so on count). The per-type split is kept as a platform extra. | count |
| `comments` | Written replies attached to the post. Private replies (Instagram story replies, which arrive as messages) do not count. | count |
| `shares` | Actions that pass the post on: public reposts, quote posts and private sends, summed. Each component is stored separately as a platform extra. | count |
| `saves` | Times a person saved or bookmarked the post for themselves. | count |
| `link_clicks` | Clicks on the outbound link in the post, as counted by the platform. Clicks anywhere else on the post do not count. Our own short-link count is a separate metric (section 8). | count |
| `profile_visits` | Visits to the account's profile that the platform attributes to this post. | count |
| `follows_gained` | New followers or subscribers the platform attributes to this post. | count |
| `watch_time` | Total time the video played, replays included. | seconds |
| `avg_watch_time` | Average play time per video play. Added because four platforms expose it (IG, FB, YouTube, Pinterest). | seconds |
| `avg_watch_pct` | Average share of the video's length watched per play, as the platform reports it. Can exceed 100% when replays count. We do not derive it from `avg_watch_time` divided by length. | percent |
| `completion_rate` | Plays that reached the end of the video divided by plays started. A platform that counts "complete" at a lower threshold (for example 95%) does not map. | percent |
| `short_link_clicks` | First-party: redirects served by our short link for this post target, bots excluded (section 8). | count |

Platform totals that mix our components differently (Instagram `total_interactions`, LinkedIn `engagement`, X `engagements`, Facebook `page_post_engagements`) are stored as platform extras and never shown as our `engagements`.

## 2. Post-level mapping

Endpoint per platform:

| Platform | Where post metrics come from | Source |
|---|---|---|
| Instagram | `GET /<IG_MEDIA_ID>/insights?metric=...` (Graph API v26.0). Media types FEED, REELS, STORY. | [IG] [W1] |
| Facebook Pages | `GET /{post_id}/insights?metric=...` (v26.0). | [FB] [W3] |
| Threads | `GET /{media-id}/insights`, period `lifetime`. Link clicks from `GET /{user-id}/threads_insights?metric=clicks`, per `link_url`. | [TH] [W4] |
| TikTok | `POST /v2/video/query/` or `/v2/video/list/` video object fields, scope `video.list`. Public videos only. | [TT] |
| YouTube | Analytics API reports filtered to one video for `likes` onward; Data API `videos.list` `statistics` for near-real-time `views`. Filter syntax for a single video: unverified. | [YT] [W6] |
| Pinterest | `GET /v5/pins/{pin_id}/analytics` with `metric_types`, `start_date` at most 90 days back. | [PI] |
| LinkedIn | Org posts: `GET /rest/organizationalEntityShareStatistics?q=organizationalEntity&shares=List(...)`, lifetime only for named shares. Member posts: `/memberCreatorPostsAnalytics`, scope `r_member_postAnalytics` (Community Management API only). Share on LinkedIn alone gives no analytics. | [LI] [W7] |
| X | `GET /2/tweets` with `public_metrics` and `non_public_metrics` (own posts, last 30 days for non-public), and `GET /2/tweets/analytics` (up to 100 ids). Every read is billed. | [X] |
| Bluesky | Counts on the `postView` object. Fetch method (for example `app.bsky.feed.getPosts`): unverified. | [BS] |
| Google Business Profile | None. Per-post insights (`localPosts.reportInsights`) were discontinued 2023-02-20. | [GBP] |

### 2a. Instagram, Facebook, Threads, TikTok, YouTube

| Canonical | Instagram | Facebook Pages | Threads | TikTok | YouTube |
|---|---|---|---|---|---|
| views | `views` (FEED, REELS, STORY) [W1] ¹ | `post_media_view` [W3] | `views` [W4] ¹ | `view_count` [TT], definition unverified ² | `views` (Analytics) [W6]; `statistics.viewCount` (Data API) [YT] ³ |
| reach | `reach` [W1] | `post_total_media_view_unique` [W3] | null ⁴ | null [TT] | null [W6] |
| impressions | null ⁵ | `post_impressions_organic` + `post_impressions_paid` [W3] ⁶ | null [W4] | null [TT] | null ⁷ |
| likes | `likes` (FEED, REELS) [W1] | sum of `post_reactions_by_type_total` [W3] | `likes` [W4] | `like_count` [TT] | `likes` [W6] |
| comments | `comments` (FEED, REELS) [W1] ⁸ | unverified ⁹ | `replies` [W4] ¹⁰ | `comment_count` [TT] | `comments` [W6] |
| shares | `shares` + `reposts` [W1] [IG] | unverified ⁹ | `reposts` + `quotes` + `shares` [W4] | `share_count` [TT] | `shares` [W6] |
| saves | `saved` (FEED, REELS) [W1] | null [W3] | null [W4] | null [TT] | null ¹¹ |
| link_clicks | `link_clicks` (STORY only) [W1] ¹² | `post_clicks_by_type`, link key name unverified [W3] | user `clicks` filtered to this post's `link_url` [W4] ¹³ | null [TT] | null [W6] |
| profile_visits | `profile_visits` (FEED, STORY) [W1] | null [W3] | null [W4] | null [TT] | null [W6] |
| follows_gained | `follows` (FEED, STORY) [W1] | null [W3] | null [W4] | null [TT] | `subscribersGained` [W6], per-video support unverified |
| watch_time | `ig_reels_video_view_total_time` (REELS), unit unverified [W1] | `post_video_view_time` (ms) [W3] | null [W4] | null [TT] | `estimatedMinutesWatched` × 60 [W6] |
| avg_watch_time | `ig_reels_avg_watch_time` (REELS), unit unverified [W1] | `post_video_avg_time_watched` (ms) [W3] ¹⁴ | null [W4] | null [TT] | `averageViewDuration` [W6] |
| avg_watch_pct | null ¹⁵ | null [W3] | null [W4] | null [TT] | `averageViewPercentage` [W6] |
| completion_rate | null ¹⁶ | null [W3] | null [W4] | null [TT] | null [W6] |

### 2b. Pinterest, LinkedIn, X, Bluesky, Google Business Profile

| Canonical | Pinterest | LinkedIn | X | Bluesky | Google Business Profile |
|---|---|---|---|---|---|
| views | null ¹⁷ | null ¹⁸ | null ¹⁹ | null [BS] | null [GBP] |
| reach | null [PI] | org: `uniqueImpressionsCount`, unverified per post ²⁰; member: `MEMBERS_REACHED` [LI] | null [X] | null [BS] | null [GBP] |
| impressions | `IMPRESSION` [PI] | org: `impressionCount` [W7]; member: `IMPRESSION` [LI] | `impression_count` (public) or analytics `impressions` [X] | null [BS] | null [GBP] |
| likes | `TOTAL_REACTIONS` [PI] | org: `likeCount` [W7] ²¹; member: `REACTION` [LI] | `like_count` [X] | `likeCount` [BS] | null [GBP] |
| comments | `TOTAL_COMMENTS` [PI] | org: `commentCount` [W7]; member: `COMMENT` [LI] | `reply_count` [X] | `replyCount` [BS] | null [GBP] |
| shares | null ²² | org: `shareCount` [W7]; member: `RESHARE` [LI] | `retweet_count` + `quote_count` [X] ²³ | `repostCount` + `quoteCount` [BS] | null [GBP] |
| saves | `SAVE` [PI] | null [LI] | `bookmark_count` [X] | `bookmarkCount` [BS] | null [GBP] |
| link_clicks | `OUTBOUND_CLICK` [PI] | null ²⁴ | `url_link_clicks` (non-public, posts under 30 days) or analytics `url_clicks` [X] | null [BS] | null ²⁵ |
| profile_visits | `PROFILE_VISIT` [PI] | member: `PROFILE_VIEW_FROM_CONTENT` [LI], meaning unverified; org: null | `user_profile_clicks` [X] | null [BS] | null [GBP] |
| follows_gained | `USER_FOLLOW` [PI] | null [LI] | analytics `follows` [X] | null [BS] | null [GBP] |
| watch_time | `VIDEO_V50_WATCH_TIME`, definition unverified [PI] | org video watch time, field name unverified [LI] | null [X] | null [BS] | null [GBP] |
| avg_watch_time | `VIDEO_AVG_WATCH_TIME`, unit unverified [PI] | null [LI] | null [X] | null [BS] | null [GBP] |
| avg_watch_pct | null [PI] | null [LI] | null [X] | null [BS] | null [GBP] |
| completion_rate | null ²⁶ | null [LI] | playback 100% count ÷ playback 0% count, field names unverified [X] | null [BS] | null [GBP] |

### Footnotes

1. Meta marks `views` (Instagram) and `views`, `shares` (Threads) as "in development" [W1] [W4]. Meta replaced `impressions` with `views`, so its views count displays as well as plays.
2. TikTok's video object lists `view_count` [TT] but our sources do not define it. Mapped provisionally to `views`; confirm the definition before showing it next to Meta views.
3. YouTube counts a view when playback starts, for long-form, Live and Shorts, since late August 2026 [YT]. That matches "played" with no minimum. [W6] warns `views` means different things in different report types; use the video-level report only.
4. Threads has no reach metric. Its `views` is not described as unique [W4].
5. Instagram media `impressions` was deprecated after 2024-07-02 [IG] [W1].
6. Both fields are "times post content appeared on screen", split by paid and organic [W3]. `post_impressions` itself is deprecated above v25 [W3]. [FB] says many Page metrics are removed for all versions by 2026-06-15; re-check both fields at build time.
7. [W6] lists no thumbnail-impressions metric; `adImpressions` is for ads.
8. Instagram story replies arrive as messages, so stories have no `comments` value [W1].
9. Facebook comment and share counts are not in the insights metric list [W3]. They likely sit on the post object; field names not checked.
10. Threads `replies` on a root post includes all nested replies; on a reply it counts direct replies only [W4].
11. `videosAddedToPlaylists` [W6] counts playlist adds, not personal saves.
12. Feed and Reels captions have no clickable links, so null is the true value for those types.
13. Threads reports `clicks` per `link_url` at user level, not per post [W4]. Because every post target gets its own short link (section 8), filtering by our short URL gives a per-post value with the same definition.
14. Returns 0 for reshared videos [W3].
15. Instagram reports average watch time but no percentage. We do not divide by length (see the definition).
16. `reels_skip_rate` is the share of views skipped within 3 seconds [W1], not completion.
17. Pinterest `IMPRESSION` is an on-screen count, mapped to `impressions`. `VIDEO_START`, `VIDEO_MRC_VIEW` and `VIDEO_10S_VIEW` [PI] are video-only plays at different thresholds; kept as platform extras.
18. LinkedIn video views exist for org video posts [LI] but field names are unverified, and they are video-only.
19. X shows `impression_count` as the post's views in its app; we map it to `impressions`. The video `view_count` [X] is video-only with no stated threshold; kept as a platform extra.
20. The per-share sample response in [W7] omits `uniqueImpressionsCount`; it appears only in aggregate responses. Confirm before relying on post-level reach.
21. `likeCount` can go negative when someone unlikes a sponsored post [W7]. Clamp displayed values at 0 and keep the raw value.
22. A Pinterest save (`SAVE`) is the platform's redistribution action, but its definition matches our `saves`, so it maps there and `shares` stays null.
23. X `GET /2/tweets/analytics` also returns a `shares` field [X] whose meaning is not documented in our sources; kept as a platform extra.
24. LinkedIn `clickCount` is "number of clicks" [W7], which covers more than the outbound link. Kept as platform extra `clicks_any`.
25. `WEBSITE_CLICKS` exists only per location per day (section 3). Our short link is the only per-post click signal on Google Business Profile.
26. `QUARTILE_95_PERCENT_VIEW` [PI] counts plays reaching 95%, a lower bar than "the end". Kept as platform extra `completion_95_rate`.

## 3. Account-level daily metrics

Pulled once a day per connected account for the previous local day. Rows are canonical names for accounts; `null` means the platform does not expose it. "derived: daily diff" means we compute it from two consecutive stored follower counts; it is labeled "derived" in the UI.

| Canonical (account) | Instagram | Facebook Pages | Threads | TikTok | YouTube |
|---|---|---|---|---|---|
| followers | `followers_count` on IG User, unverified ²⁷ | `page_follows` [W3] | `followers_count` [W4] | `follower_count` [W5] | channel subscriber count, field unverified |
| follows_gained | `follows_and_unfollows`, `follow_type` breakdown [W2] | `page_daily_follows_unique` [W3] | derived: daily diff | derived: daily diff | `subscribersGained` [W6] |
| unfollows | `follows_and_unfollows` [W2] | `page_daily_unfollows_unique` [W3] | null | null | `subscribersLost` [W6] |
| reach | `reach` [W2] | `page_total_media_view_unique` [W3] | null | null | null [W6] |
| views | `views` [W2] | `page_media_view` [W3] | null ²⁸ | null | `views` [W6] |
| impressions | null (deprecated) [W2] | `page_posts_impressions` [W3] ²⁹ | null | null | null [W6] |
| profile_visits | null [W2] | `page_views_total` [W3] | `views` [W4] ²⁸ | null [W5] | null [W6] |
| link_clicks | null ³⁰ | null, unverified | `clicks` (per `link_url`) [W4] | null [W5] | null [W6] |
| watch_time | null | `page_video_view_time` (ms) [W3] | null | null | `estimatedMinutesWatched` × 60 [W6] |

| Canonical (account) | Pinterest | LinkedIn | X | Bluesky | Google Business Profile |
|---|---|---|---|---|---|
| followers | follower count field, unverified | org: follower statistics, field unverified (`r_organization_followers` scope exists [LI]); member: unverified | `followers_count` on user object, unverified | `followersCount` on profile, unverified | null |
| follows_gained | unverified ³¹ | org: unverified | derived: daily diff | derived: daily diff | null |
| unfollows | null | null | null | null | null |
| reach | null | org: `uniqueImpressionsCount` (DAY interval), unverified ³² | null | null | null |
| views | null | null | null | null | null |
| impressions | `IMPRESSION` via account analytics, unverified ³¹ | org: `impressionCount` (DAY interval) [W7] | null ³³ | null | sum of `BUSINESS_IMPRESSIONS_DESKTOP_MAPS`, `_DESKTOP_SEARCH`, `_MOBILE_MAPS`, `_MOBILE_SEARCH` [GBP] ³⁴ |
| profile_visits | `PROFILE_VISIT` via account analytics, unverified ³¹ | org page views, field unverified | null | null | null |
| link_clicks | `OUTBOUND_CLICK` via account analytics, unverified ³¹ | null ²⁴ | null ³³ | null | `WEBSITE_CLICKS` [GBP] |
| watch_time | unverified ³¹ | null | null | null | null |

Google Business Profile extras, stored under their own names: `CALL_CLICKS`, `BUSINESS_DIRECTION_REQUESTS`, `MESSAGING_CLICKS`, `BUSINESS_BOOKINGS`, `BUSINESS_FOOD_MENU_CLICKS` [GBP]. Instagram extras: `profile_links_taps` (address, call, email and text buttons) and `accounts_engaged` [W2]. TikTok extras: `likes_count`, `video_count` [W5].

27. [W2] mentions follower count only in a limitation note and does not name the field. [IG] does not list it.
28. Threads user-level `views` is "times the profile was viewed" [W4]. It maps to `profile_visits`, not `views`.
29. `page_posts_impressions` counts appearances of the Page's posts, not of the Page itself. `page_impressions_unique` is deprecated [W3].
30. `profile_links_taps` [W2] covers address, call, email and text buttons, not the website link.
31. A Pinterest account analytics endpoint is not in [PI]. Until it is confirmed, account values come from summing Pin-level `daily_metrics` fetched live (Pinterest data cannot be stored; see section 6).
32. Appears in the first daily element of the sample in [W7], spelled `uniqueImpressionsCounts` there, and missing from later elements.
33. X has no account-level endpoint in [X]. Summing post-level values is possible but every read is billed; v1 does not do it.
34. Google's counting rule for these impressions (for example, one per person per day) is not in [GBP]: unverified. If it is per person per day, the sum is closer to reach and must move rows.

## 4. Data delay and availability by post type

| Platform | Stated delay | Availability rules by post type | Source |
|---|---|---|---|
| Instagram | Up to 48 h. | FEED: views, reach, likes, comments, shares, reposts, saved, profile_visits, follows. REELS: views, reach, likes, comments, shares, reposts, saved, watch time, avg watch time, skip rate. STORY: views, reach, shares, reposts, link_clicks, profile_visits, follows, replies, navigation; only for 24 h after posting; values under 5 return error 10. Some metrics need 100+ followers. Metrics kept 2 years. | [IG] [W1] |
| Facebook Pages | Most metrics update once every 24 h; some several times a day. | Video metrics only on video and Reel posts. Story metrics: unverified. Last 2 years only; 90 days per query; Pages need 100+ likes. | [FB] [W3] |
| Threads | Not stated. | Same metrics for TEXT, IMAGE, VIDEO, CAROUSEL. Nested replies have no metrics; `REPOST_FACADE` returns empty. No data before 2024-04-13. | [TH] [W4] |
| TikTok | Not stated. | Public videos only. Posts from an unaudited app are private, so they return no metrics until the audit passes. Whether photo posts appear in `video.query`: unverified. | [TT] |
| YouTube | Data API statistics near real time; Analytics API 48 to 72 h. | Same metrics for Shorts and long-form. | [YT] |
| Pinterest | Not documented. | Video metrics only on video Pins. `start_date` at most 90 days back. | [PI] |
| LinkedIn | Not stated. | Org: rolling 12-month window; per-share queries are lifetime totals, no daily series [W7]. Member: needs CMA; Share on LinkedIn alone gives nothing. | [LI] [W7] |
| X | Not stated. | Non-public metrics (link clicks, profile clicks, playback quartiles) only for posts from the last 30 days. Video metrics only on video posts. | [X] |
| Bluesky | Near real time (AppView), exact delay unverified. | Same counts for every post. No impressions or reach at all. | [BS] |
| Google Business Profile | Not stated. | No post metrics. Location metrics daily. | [GBP] |

Rule: any snapshot taken before a platform's stated delay has passed (48 h for Instagram, 24 h for Facebook, 72 h for YouTube Analytics) is stored with `provisional = true` in the UI and is never used for rankings, best-time estimates or report claims.

## 5. Ingestion schedule

Base schedule for post metrics, measured from the confirmed publish time (`confirmed_at`), not the scheduled time:

1 h, 6 h, 24 h, 72 h, 7 d, 30 d, then every 7 days (37, 44, 51, 58, 65, 72, 79, 86 d) and a last pull at 90 d. After 90 days, no further post pulls.

Account metrics: once a day at 06:00 in the workspace timezone for the previous local day, plus a re-pull of the two days before it to pick up late data (Instagram and YouTube both report delays up to 48 to 72 h). The latest pull for a date overwrites nothing; it is a new row only if a value changed.

All pulls for one account that fall due within the same 15-minute window are batched into the fewest calls the API allows.

Per-platform adjustments:

| Platform | Adjustment | Reason |
|---|---|---|
| Instagram | Stories: pulls at 1 h, 6 h and 23 h only. Feed and Reels: base schedule. Pause the account's jobs when `X-Business-Use-Case-Usage` passes 75% of any limit. | Story metrics disappear after 24 h; call budget is 4,800 × impressions per 24 h. [IG] |
| Facebook Pages | Base schedule; 1 h and 6 h are provisional. Skip the 90-day pull for posts older than 2 years (none in v1). | Most metrics refresh once a day. [FB] |
| Threads | Base schedule. Link clicks pulled with the account's daily job (period `day`), not per post. | `clicks` is user-level per `link_url`. [W4] |
| TikTok | Clock starts at the `post.publish.publicly_available` webhook, not at our send. No pulls while the post is private or in the creator's inbox. Batch up to 20 video ids per `video.query`. | Only public videos return metrics; moderation can take hours. [TT] |
| YouTube | 1 h, 6 h and 24 h use Data API `videos.list` statistics (1 unit each). Analytics API pulls start at 72 h. Every 30 days, re-pull the full daily series for each stored video and channel (section 6). | 48 to 72 h Analytics latency; 30-day refresh duty. [YT] |
| Pinterest | No scheduled post pulls. Values are fetched when a person opens a view or a report renders. | Storage of Pinterest API data is barred. [PI] |
| LinkedIn | One batched `organizationalEntityShareStatistics` call per org per pull slot, listing every share due. Member posts: base schedule, but rows expire after 48 h. Development tier budget: stay under 400 calls per app per day and 80 per member per day; when the budget runs short, drop 1 h and 6 h first. | 500 calls/app/day and 100/member/day in Development tier. [LI] |
| X | Pull only if the workspace has an approved X budget. Use `GET /2/tweets/analytics` with up to 100 ids per call. Last pull with non-public metrics at 30 d; 37 d to 90 d pulls request public metrics only. | Reads billed per resource ($0.001 owned reads, deduplicated per 24 h UTC window); non-public metrics end at 30 days. [X] |
| Bluesky | Base schedule, batched. | No auth needed for counts; 3,000 requests per 5 min per IP. [BS] |
| Google Business Profile | No post metric pulls. Poll `localPosts.get` only until the post state is `LIVE` or `REJECTED`. Location metrics daily. | No per-post insights. [GBP] |

X cost at the base schedule: 15 pulls per post, about $0.015 per post over 90 days if each pull is a separate billed read. Shown in the workspace's X budget view.

## 6. Retention

Storage model, unchanged from the data model: `metrics_snapshots` is append-only; rows are never updated. Each row gets `expires_at` at insert from the rule below. A daily purge job is the only way rows leave, and it logs counts, not values. `raw_api_responses` stores sanitized bodies (tokens, cookies, emails and other personal fields stripped) for 30 days unless the rule below is shorter. Derived values (engagement rates, best-time inputs) follow the retention of the data they come from.

Purge triggers for every platform: the owner disconnects the account, a platform deauthorization or data-deletion request arrives, or the workspace is deleted. Those purges finish within 24 hours.

| Platform | Snapshots kept | Raw responses kept | Extra purge triggers | When we cannot store, we show | Source |
|---|---|---|---|---|---|
| Instagram, Facebook, Threads | Until account disconnect or deletion request. No cap found in our sources. | 30 days | Meta data-deletion callback | n/a | [IG] [FB] [TH] |
| TikTok | Until disconnect. No cap found in our sources. | 30 days | `authorization.removed` webhook | n/a | [TT] |
| YouTube | 30 days per row, unless refreshed. The 30-day re-pull writes fresh daily rows from the Analytics API; old rows then expire. Intraday rows (1 h, 6 h) cannot be re-pulled and expire at 30 days. | 30 days | In-app revocation: delete within 7 days. Revocation in Google settings: within 30 days. Authorization re-checked every 30 days before refreshing. | Daily history beyond 30 days comes from the refreshed rows; the 1 h and 6 h early curve shows only for posts under 30 days old. | [YT] |
| Pinterest | Nothing. | Nothing. Logs must not contain response bodies. | n/a | Fetched live on view, up to 90 days of daily values, labeled "live from Pinterest, not stored". Reports render Pinterest numbers at view time. | [PI] |
| LinkedIn member posts | 48 hours | 48 hours | n/a | Lifetime totals fetched live on view. No history curve. | [LI] |
| LinkedIn org posts | 6 weeks; 6 months if the org authenticated into our app (see open questions; default 6 weeks until confirmed). | 30 days | n/a | Older totals fetched live (12-month window). Older curves are not shown. | [LI] |
| X | Until a deletion trigger. | 30 days | Within 24 hours of an X request, a user request, or the post being deleted or suspended on X (a 404 on our pull counts). All X data within 10 business days if our API access ends. | After a purge: "removed under X's data rules". | [X] |
| Bluesky | Until a deletion trigger. | 30 days | Post deleted on Bluesky (not found on pull, or a Jetstream delete event) or the user asks. | n/a | [BS] |
| Google Business Profile | Location daily metrics 30 days. | 30 days | n/a | Older days fetched live from the Performance API. | [GBP] |
| First-party (`links`, `link_clicks`) | Kept for the life of the workspace. Ours. | n/a | Workspace deletion | n/a | [ARP] |

Platform storage terms for Meta and TikTok were not read in Phase 0 research; "no cap found" is not "no cap" (open question).

## 7. Engagement rate

`engagements = likes + comments + shares + saves`, using the canonical mappings in section 2. A component that is null for the platform adds 0 and is listed as "not available" next to the number. Link clicks, profile visits, follows and views are not engagements.

Denominator, in this order:

1. `reach`, if the platform gives it for this post.
2. else `impressions`.
3. else `followers` from the account's last daily row on or before the publish date.

`engagement_rate = engagements / denominator`. Every display shows the denominator with it, for example "4.2% of reach (1,240)" or "1.1% of followers (3,580)".

| Platform | Denominator used |
|---|---|
| Instagram | reach |
| Facebook Pages | reach |
| Threads | followers |
| TikTok | followers |
| YouTube | followers (subscribers) |
| Pinterest | impressions (live) |
| LinkedIn | reach if the per-post value is confirmed, else impressions |
| X | impressions |
| Bluesky | followers |
| Google Business Profile | none: no post engagements. Show `short_link_clicks` only. |

Rules:

- The standard comparison point is the 7-day snapshot. Posts younger than 7 days show "so far" and are not ranked.
- Show the rate only when the denominator is at least 100. Below that, show counts.
- Rank and compare only posts on the same platform with the same denominator type. Never average rates across platforms.
- Provisional snapshots (section 4) are never used.

## 8. First-party attribution

Every post target that carries a URL gets its own short link (`links` row, one per target and destination). The owner's link in the composer is replaced with the short link at publish time.

UTM parameters added to the destination:

| Parameter | Value |
|---|---|
| `utm_source` | platform slug: `instagram`, `facebook`, `threads`, `tiktok`, `youtube`, `pinterest`, `linkedin`, `x`, `bluesky`, `google_business` |
| `utm_medium` | `social` |
| `utm_campaign` | campaign slug if the post has one, else the workspace slug |
| `utm_content` | the target id |

If the destination already has any `utm_` parameter, we keep the owner's values and add none.

`short_link_clicks` counts redirects we serve, after dropping requests from known link-preview and crawler user agents (Meta, X, Slack, LinkedIn, Pinterest and search bots; list maintained in code) and `HEAD` requests. Bots are dropped before insert. We store time, referrer host, country and device, never the IP. v1 counts clicks, not unique visitors.

How it differs from platform `link_clicks`:

- Platforms count taps inside their app, including taps that never reach our server (closed tab, failed load). We count arrivals at our redirect. Expect ours to be lower.
- The two are shown side by side, never summed, and never substituted for each other.
- Ours exists on every platform that allows a link. On Google Business Profile it is the only per-post click number. On Threads, our per-post short link is what makes the platform's per-`link_url` clicks attributable to one post.
- Instagram feed, Reels and TikTok captions have no clickable links. A bio short link per account attributes clicks to the account and day, not to a post.
- Cost on X: a post that contains any URL costs $0.20 instead of $0.015 [X]. The composer shows this before an X post with a link is scheduled.

## 9. Best time to post

Computed per account and platform, weekly, after the Monday report job.

Buckets: 28 per week, in the workspace timezone, by confirmed publish time: 7 days × 4 dayparts (00:00 to 06:00, 06:00 to 11:00, 11:00 to 16:00, 16:00 to 24:00).

Outcome per post: `y = ln(1 + engagements_7d) − median ln(1 + engagements_7d)` over the account's posts on that platform in the window. Positive means better than the account's typical post. For Google Business Profile, use `short_link_clicks` at 7 days instead of engagements.

Window: the last 180 days, or less where retention is shorter (LinkedIn org 42 days; YouTube rebuilt from refreshed rows). Excluded: stories, paid or boosted posts (Facebook `is_from_ads` breakdown), failed posts, posts under 7 days old, provisional values.

Prior: for platform `p` and bucket `b`, the mean `y` across all our accounts on that platform, shrunk toward 0:

`m_pb = (sum of y over all accounts' posts in b) / (N_pb + 10)`

Used only when the platform has at least 3 accounts and 30 posts in the window; otherwise `m_pb = 0` (no preference).

Account estimate for bucket `b`, with `n` of the account's posts in it and mean `ȳ`:

`θ = (n × ȳ + k × m_pb) / (n + k)`, with `k = 5`.

Standard error: `se = s / sqrt(n + k)`, where `s` is the standard deviation of `y` across the account's posts, or across the platform's posts if the account has fewer than 10.

Shown as a multiplier on the typical post: `exp(θ)`, with an 80% range `exp(θ ± 1.28 × se)`. Example: "Tuesday 16:00 to 24:00: about 1.4× your typical post (0.9× to 2.1×), from 6 of your posts plus 4 other Instagram accounts."

Confidence label: High when `n ≥ 8` and the 80% range is above 1.0×; Medium when `n ≥ 3`; Low otherwise.

Minimums: an account-specific suggestion needs at least 15 eligible posts on that platform in the window. Below that, show the prior alone, labeled "pattern across our accounts, not yours yet". If the prior is also unavailable, show "not enough data". Recommend at most 3 buckets, and only buckets rated Medium or High.

Platform limits: Pinterest is computed on demand from live data, with no stored inputs and no cross-account prior. LinkedIn member posts get no estimate (48-hour storage). Revisit `k` after six months by estimating it from the data (within-bucket variance divided by between-account variance of bucket means).

## 10. Weekly report

Generated Monday per workspace. Report week is Monday to Sunday in the workspace timezone.

Claim rule: every sentence that states a number or a comparison is stored as a claim with references to the snapshot rows, link-click rows or live queries behind it. Each claim renders as a link to a view of those numbers. A claim with no references fails generation and is dropped. Numbers from platforms we cannot store (Pinterest, LinkedIn past its cap) render live when the report is opened; if the platform no longer returns them, the claim shows "no longer available under <platform>'s data rules".

Sections, in order:

1. **What went out.** Count of confirmed posts per business and platform, each linking to its post detail page (proof of delivery).
2. **What failed.** Every target that ended failed, outcome unknown or rejected, with the plain error, the fix, and whether it was retried.
3. **Top and bottom posts.** Per platform, the best and worst post by 7-day engagement rate among posts that turned 7 days old this week, with denominator shown. The reason must compare a measurable attribute against the account's own posts (format, time bucket, link present, caption length, first-line hook type), for example "Reels beat photos in 3 of 3 pairs this month". If no attribute separates them in the data, the report says "no clear pattern" instead of guessing.
4. **One or two changes.** Each change cites a claim from section 3 or from the best-time estimate (High or Medium confidence only).
5. **One small experiment.** One variable, the posts it applies to, the metric and denominator used, the success threshold, and the end date. Next week's report states the result.

First-party clicks appear wherever a post had a short link, next to the platform's link clicks.

## Open questions

1. Meta and TikTok platform terms on storing API data were not read. Are there retention caps beyond the deletion callbacks?
2. LinkedIn's 6-month org cap applies "if that org authenticated into your app". Does an org admin connecting through our OAuth count? Default is 6 weeks until confirmed.
3. Does storing Pinterest Pin ids (needed to fetch live metrics) count as storing Pinterest API data?
4. Should the engagement-rate fallback add `views` before `followers`? Threads, TikTok and YouTube expose views but no reach or impressions, and "% of followers" understates Shorts and TikTok posts badly.
5. TikTok `view_count` definition: confirm it means plays with no minimum before showing it beside Meta views.
6. Fields still to confirm in official docs before connector builds: Instagram `followers_count`, Facebook comment and share counts and the `post_clicks_by_type` link key, YouTube subscriber count and per-video report filters, Pinterest account analytics and follower count, LinkedIn org follower and page-view statistics and per-share reach, X user `followers_count` and playback quartile field names, Bluesky fetch method and `followersCount`, Google Business Profile impression counting rule, Instagram watch-time units.
7. Unique short-link visitors need a visitor id column that `link_clicks` does not have. Add a daily-salted hash, or stay with click counts in v1?
8. Short-link domain: which domain, and is it per business or shared? A shared domain ties all businesses together publicly.
9. Do derived values (engagement rates, best-time inputs) count as platform data for retention? This spec assumes yes.
