Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://docs.x.com/x-api/getting-started/pricing
2. https://docs.x.com/x-api/fundamentals/post-cap
3. https://docs.x.com/x-api/getting-started/free-credits
4. https://docs.x.com/changelog
5. https://docs.x.com/x-api/getting-started/about-x-api
6. https://docs.x.com/x-api/getting-started/getting-access
7. https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code (read inside https://docs.x.com/llms-full.txt)
8. https://docs.x.com/fundamentals/counting-characters (in llms-full.txt)
9. https://docs.x.com/x-api/fundamentals/rate-limits
10. https://docs.x.com/x-api/posts/create-post (raw `.md` with OpenAPI schema)
11. https://docs.x.com/x-api/media/quickstart/best-practices
12. https://docs.x.com/x-api/media/quickstart/media-upload-chunked (in llms-full.txt)
13. https://docs.x.com/x-api/media/create-media-metadata (raw `.md`)
14. https://docs.x.com/x-api/fundamentals/metrics (in llms-full.txt)
15. https://docs.x.com/x-api/posts/get-posts-analytics (raw `.md`)
16. https://docs.x.com/x-api/webhooks/introduction and https://docs.x.com/x-api/account-activity/introduction (in llms-full.txt)
17. https://docs.x.com/developer-guidelines (in llms-full.txt)
18. https://devcommunity.x.com/t/important-update-legacy-x-api-basic-plans-are-moving-to-pay-per-use-ppu/266305 (official announcement; content via search excerpt, page returned 403 to fetch)
19. https://devcommunity.x.com/t/important-update-legacy-x-api-pro-plans-are-moving-to-pay-per-use-ppu/273255 (official announcement, 2026-08-14; via search excerpt)
20. https://x.com/XDevelopers/status/2019881225587167406 (official account, Feb 2026; via search excerpt)
21. https://devcommunity.x.com/t/pay-per-use-post-2-tweets-returns-403-you-are-not-permitted-to-perform-this-action-since-9-oct-app-id-33226900/278158 (forum)
22. https://devcommunity.x.com/t/pay-per-use-oauth-1-0a-post-2-tweets-with-media-ids-returns-403-you-are-not-permitted-to-perform-this-action-after-only-3-successful-image-posts/258317 (forum)
23. https://devcommunity.x.com/t/new-pay-per-use-account-no-create-project-button-standalone-apps-only-post-2-tweets-fails-403-read-works/257250 (forum)
24. https://devcommunity.x.com/t/errors-on-migrated-to-pay-per-use/267201 (forum)
25. https://devcommunity.x.com/t/x-api-v2-update-addressing-llm-generated-spam/257909 (official, linked from [4]; not opened)
26. https://docs.x.com/x-ads-api (Ads API guides incl. Scheduled Tweets, in https://docs.x.com/llms-full.txt)

developer.x.com returned HTTP 402 to fetch; devcommunity.x.com returned 403, so forum items are from search excerpts (titles/summaries), unverified in detail.

API version current today: X API v2 (`https://api.x.com/2/...`); v1.1 is legacy with limited support [5].

## Auth flow and scopes
- OAuth 2.0 Authorization Code with PKCE (recommended) or OAuth 1.0a user context [6][7]. Authorize at `https://x.com/i/oauth2/authorize`, token at `POST /2/oauth2/token` [7].
- Scopes for a scheduler: `tweet.read tweet.write users.read media.write offline.access` (`POST /2/tweets` requires `tweet.write tweet.read users.read`; `media.write` = upload media) [7][10].
- Confidential clients (Web App, Automated App/bot) get a client secret; Native/SPA are public clients [7].
- Developer account: sign in at console.x.com, accept Developer Agreement, describe use; no approval step is described [6].
- 2026-09-21: stored OAuth 1.0a user tokens can be exchanged for OAuth 2.0 tokens without re-consent [4].

## Token lifetimes and refresh rules
- OAuth 2.0 access token: 2 hours; refresh token issued only with `offline.access`, about 6 months, single-use (save the new one each refresh; one refresh per user at a time) [7].
- OAuth 1.0a user tokens: no expiry [7].

## App review / access tiers (pricing) and what is blocked until approved
EXACT current self-serve model (cost flag):
- Pay-Per-Use (credit-based) is the only self-serve plan documented: "No subscriptions"; buy prepaid credits in the Developer Console; credits deducted per request [1][5]. Launched 2026-02-06 [4].
- Monthly price: none (prepaid credits). Free credits: $20 after first credit purchase (card-add alone no longer qualifies since 2026-10-13) plus a match of first auto-recharge up to $50; expire 3 months after grant [3][4].
- Write prices per request: Post create $0.015; Post create with URL $0.200; summoned reply $0.010; Media Metadata $0.005; Interaction delete $0.010; Content manage $0.005 [1][4].
- Read prices per resource: Post $0.005; User $0.010; Owned Reads $0.001 (from 2026-04-20) [1][4]. Same resource deduplicated within a 24-hour UTC window [1].
- Post numbers in Own Your Post (2026-12-17, migration 0069): `GET /2/tweets?ids=…&tweet.fields=public_metrics` (up to 100 ids a call), read only at 1 day and 7 days after a post went out, so about $0.01 a post. Mapped: impression_count = views, like_count = likes, reply_count = comments, retweet_count+quote_count = shares, bookmark_count = saves [14]. Not used: Owned Reads ($0.001) apply only to `/2/users/{id}/…` endpoints and only when the signed-in user owns the developer app [1].
- Read cap: 3,000,000 Post reads per monthly billing cycle on pay-per-use; Enterprise beyond that [1][2].
- Write cap: no monthly post-write cap documented [1][2]; writes are bounded by rate limits (below) and credit balance; out of credits = requests fail [2].
- Enterprise: custom pricing via interest form; custom rate limits [1][9].
- Legacy tiers (closed): Legacy Free users moved to pay-per-use with a one-time $10 voucher (Feb 2026) [4][20]. Basic (legacy, $200/month) deprecated; subscribers auto-migrated after 2026-06-01 [18]. Pro (legacy, $5,000/month) deprecated; auto-migrated at end of billing cycle after 2026-09-01; default auto-recharge $5,000 under $250 balance, $10,000 cap per cycle [19]. ($200 and $5,000 figures are the initial credit charges named in the migration announcements [18][19].)
- Blocked on self-serve: quote posts (`quote_tweet_id` needs Enterprise) [10]; programmatic replies unless the original author summoned the account (since 2026-02-23), with "additional restrictions" on programmatic @mentions and quotes [4][25]; Following, Likes, Quote-Posts via API removed from self-serve (2026-04-16) [4].

## Post types available through the API
- `POST /2/tweets`: text, up to 4 photos or 1 GIF or 1 video, polls (2-4 options, 1-25 chars each, 5-10,080 min), replies, community posts (`community_id`), geo, `reply_settings`, `nullcast`, `card_uri`, super-follower options, edits via `edit_options.previous_post_id` [10]. Quote posts Enterprise-only [10]. Articles draft/publish endpoints launched 2026-06-11 [4] (not read in detail).

## Caption / title / hashtag / mention limits
- 280 weighted characters; Latin/punctuation weight 1; emoji, CJK, other Unicode weight 2; any URL counts 23 (t.co); text normalized to NFC; hashtags count normally; auto-populated reply mentions do not count, added mentions do [8]. Use twitter-text `parseTweet().weightedLength` [8].
- Longer posts: X Help "About X Premium" (https://help.x.com/en/using-x/x-premium, read 2026-12-14) lists longer posts in the Basic tier and says subscribers can post up to 25,000 characters; Premium and Premium+ include all Basic features. Own Your Post gives Basic, Premium and Premium+ 25,000 and None 280. Long posts through the API on a Basic account: unverified.
- Alt text via `POST /2/media/metadata`: `alt_text.text` max 1,000 [13].
- Mentions/quotes posted programmatically face extra restrictions on self-serve tiers [4].

## Media specs
- Images JPG/PNG/GIF/WEBP, 5 MB (animated GIF 15 MB, max 1280x1080, 350 frames, 300M pixel-frames) [11].
- Video required: <= 60 fps, 32x32 to 1280x1024, aspect 1:3 to 3:1, 1:1 pixel aspect, YUV 4:2:0, AAC-LC audio, no open GOP, progressive [11]. Recommended H.264 High, 1280x720/720x1280/720x720, >= 5,000 kbps video, AAC >= 128 kbps [11]. The recommended 720x1280 is itself over 1024 tall, and a 1080x1920 vertical clip is reported to upload and post through the API, so Own Your Post allows up to 1920 on each side (migration 0068, 2026-12-17).
- Duration/size by posting user's status: default 0.5 s-20 min, 8 GB; Premium/verified 0.5 s-125 min, 16 GB [10][11]. Unsubscribed users get 720p playback [11].
- Per post: 4 photos or 1 GIF or 1 video [10][11].

## Publish flow
- Images: single `POST /2/media/upload`, or chunked [11][12].
- Video/large media (async): `POST /2/media/upload/initialize` (JSON; returns `id`, `expires_after_secs` 86,400) → `POST /2/media/upload/{id}/append` (segments <= 5 MB recommended, 8 MB max) → `POST /2/media/upload/{id}/finalize` → poll `GET /2/media/upload?command=STATUS` while `processing_info.state` is `pending`/`in_progress`, honoring `check_after_secs`, until `succeeded`/`failed` → `POST /2/tweets` with `media.media_ids` [12]. Old `command=INIT/APPEND/FINALIZE` style is retired [12].
- Duration limits are re-checked at post time; an over-length video can pass finalize and fail `POST /2/tweets` with 403 [11].

## Rate limits and how to read remaining quota
- Headers on every response: `x-rate-limit-limit`, `x-rate-limit-remaining`, `x-rate-limit-reset` (epoch); exceed → HTTP 429 code 88 [9].
- `POST /2/tweets`: 100 per 15 min per user; 10,000 per 24 h per app [9]. `DELETE /2/tweets/:id`: 50/15 min per user [9].
- Media: initialize/append/finalize 1,875/15 min per user, 180,000/24 h per app; `GET /2/media/upload` 1,000/15 min per user [9]. `GET /2/tweets/analytics` 300/15 min [9].
- Billing quota is separate from rate limits: watch "Credit balance" in the Developer Console and set balance alerts/spend caps; usage endpoint `GET /2/usage/tweets` tracks Post consumption [1][2].

## Native scheduling support
- None for organic posts: `POST /2/tweets` has no publish-time field [10]. "Scheduled Tweets" appear only in the Ads API guides [26]; using them for organic posting: unverified.

## Analytics fields available and delay
- Public metrics (any auth): `retweet_count, reply_count, like_count, quote_count, bookmark_count, impression_count`; video `view_count` [14].
- Non-public (user context, own posts, only posts from last 30 days): `url_link_clicks, user_profile_clicks, engagements`, video playback 0/25/50/75/100% counts; organic and promoted variants [14].
- `GET /2/tweets/analytics`: up to 100 ids, `start_time`/`end_time`, granularity hourly/daily/weekly/total; fields include impressions, engagements, likes, replies, retweets, quote_tweets, bookmarks, shares, url_clicks, user_profile_clicks, detail_expands, hashtag_clicks, permalink_clicks, media_views, follows, unfollows, app_opens, app_install_attempts, email_tweet [15].
- Every read is billed (Owned Reads $0.001 per resource) [1]. Delay: not stated for post metrics (unverified).

## Webhooks
- V2 Webhooks API (CRC + signature) delivers X Activity API (XAA), Account Activity API (AAA, being deprecated in favor of XAA), and Filtered Stream Webhooks (Enterprise) [16][4]. XAA added post create/delete events 2026-06-04 [4]. Availability/pricing of XAA on pay-per-use: unverified.

## Data deletion / deauthorization requirements
- Delete X content within 24 hours when X requests, when the user requests, or when content is deleted/suspended on X; delete all X data within 10 business days if API access ends [17]. Compliance endpoints/firehose recommended for deletion events [17].
- Automated accounts must be labeled; app behavior must be clear to users [17].

## Known failure modes (forums)
- Widespread 2026 reports: `POST /2/tweets` returns 403 "You are not permitted to perform this action" on pay-per-use apps with credits and Read+Write set, while reads and media upload work; no official root cause found [21][22][23]. Suggested: regenerate user token after switching to Read+Write; test text-only post.
- New pay-per-use accounts: standalone apps only, no Projects [23].
- Basic→PPU migrations with zero credits or missing prorated credits causing failed requests [24][18].
- Over-length video passes finalize then 403 at post time [11].
- Programmatic replies/mentions silently restricted since 2026-02-23 [4].

## Synthetic-content disclosure field
- `POST /2/tweets` body field `made_with_ai` (boolean): discloses that the post contains generated/synthetic media [10]. Also `paid_partnership` (boolean, added 2026-06-03) for paid promotion [4][10].
- Owner policy: default `made_with_ai` unset/false; if a platform forces disclosure, stop and ask.

## Differences from the brief
- Brief: "write access and pricing tiers change often." Confirmed. Current exact state: no self-serve monthly tiers remain. Pay-Per-Use (prepaid credits) is the self-serve plan; Basic ($200/mo) and Pro ($5,000/mo) are legacy and force-migrated (Basic after 2026-06-01, Pro after 2026-09-01); Free is gone (Feb 2026 $10 voucher); Enterprise is custom [1][4][18][19][20].
- Post-write cap: none on pay-per-use; limited by 100 posts/15 min/user and 10,000/24 h/app plus credit balance [1][9]. Read cap: 3M Post reads/month [1][2].
- Pay-per-use exists: yes. COST FLAG: each post costs $0.015, but a post containing a URL costs $0.20 (13x) [1]. Example: 30 posts/month per connected account = $0.45 without links, $6.00 with links, plus reads for analytics.
- Not in brief: quote posts Enterprise-only; programmatic replies/mentions restricted on self-serve; `made_with_ai` field exists.

## Re-read 2026-12-14: delete a post (enabled)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://docs.x.com/x-api/posts/delete-post. `DELETE /2/tweets/:id`, scopes `tweet.read`, `tweet.write`, `users.read` (already asked for). Answer `data.deleted` (boolean); anything but true is treated as not deleted. 404 counts as already gone.
- Pricing: https://docs.x.com/x-api/getting-started/pricing lists "Interaction: Delete $0.010 per request" next to "Post: Create $0.015". The page does not say whether "Interaction: Delete" covers deleting posts, so the confirm step says X may charge about $0.01 for each post deleted. unverified until the first live delete shows on the usage page.
- A thread is deleted last part first, then the first part (each part is one request).
