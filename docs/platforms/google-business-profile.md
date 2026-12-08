Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts (last updated 2026-04-15)
2. https://developers.google.com/my-business/content/posts-data (last updated 2026-08-28)
3. https://developers.google.com/my-business/content/prereqs
4. https://developers.google.com/my-business/content/basic-setup
5. https://developers.google.com/my-business/content/limits
6. https://developers.google.com/my-business/content/sunset-dates
7. https://developers.google.com/my-business/content/latest-updates (last updated 2026-10-09)
8. https://developers.google.com/my-business/content/overview
9. https://developers.google.com/my-business/content/implement-oauth
10. https://developers.google.com/my-business/content/upload-photos
11. https://developers.google.com/my-business/reference/rest/v4/accounts.locations.media
12. https://developers.google.com/my-business/reference/rest/v4/accounts.locations.localPosts/reportInsights
13. https://developers.google.com/my-business/reference/performance/rest and .../performance/rest/v1/DailyMetric (last updated 2026-10-16)
14. https://developers.google.com/my-business/content/notification-setup and https://developers.google.com/my-business/reference/notifications/rest/v1/NotificationSetting
15. https://developers.google.com/my-business/content/policies
16. https://developers.google.com/my-business/reference/rest/Shared.Types/ErrorCode
17. https://developers.google.com/identity/protocols/oauth2
18. https://developers.google.com/identity/protocols/oauth2/scopes
19. https://support.google.com/business/answer/7342169 (Create & manage posts)
20. https://support.google.com/business/answer/7213077 (photos, videos & posts content policy)
21. https://support.google.com/business/answer/6123536 (photo guidelines)
22. https://support.google.com/businesshome/answer/17190873 (Business Home beta posts)
23. https://www.ayrshare.com/solutions/google-business-api-error-403-location-not-verified-how-to-fix-it/ (third-party, via search)
24. https://help.socialchamp.com/?p=32033 (third-party, via search)
25. https://community.make.com/t/google-my-business-business-profile-creating-posts-via-api-fails-403-mybusiness-googleapis-com-legacy-api-confusion/99258 (forum, via search)

API version current today: Local posts and post media remain on Google My Business API v4 (`https://mybusiness.googleapis.com/v4/accounts/{accountId}/locations/{locationId}/localPosts`), labeled v4.9 in the deprecation table [1][2][6]. No newer posts API exists in the docs read; the v1 split APIs (Account Management, Business Information, Performance, Notifications, Verifications, Lodging, Place Actions) do not cover posts [4][5]. localPosts is actively maintained: `RecurrenceInfo` added 2026-04-07 [7].

## Auth flow and scopes
- Google OAuth 2.0 (web server flow, offline access for refresh tokens) with scope `https://www.googleapis.com/auth/business.manage` [9][12][18].
- Acting user must be owner or manager of the profile/location [3][24].
- Configure Cloud project, OAuth consent screen, and enable the Business Profile APIs (Google My Business API is only visible after approval) [4][9]. Whether `business.manage` needs Google OAuth sensitive-scope verification: unverified.

## Token lifetimes and refresh rules
- Refresh tokens can stop working if: user revokes; unused 6 months; account exceeds live refresh-token limit (100 per Google Account per OAuth client); time-based access expired; admin restricts the scope [17].
- Apps with external user type in "Testing" publishing status get refresh tokens that expire in 7 days [17]. Move the consent screen to production before customers connect.
- Access-token lifetime: returned as `expires_in`; exact value not stated on pages read (unverified).

## App review / access requirements and what is blocked until approved
- Submit the GBP API contact form, option "Application for Basic API Access", from an email that is owner/manager on a profile; need a profile verified and active 60+ days and a business website on that profile; include Cloud project number [3].
- Until approved, quota shows 0 QPM and every call fails; approved projects get 300 QPM [3][5]. Do not request a quota increase instead of applying [5].
- Review time not stated; result by email [3].
- Policies: third parties may not use your API project for their own automated access; each user signs in [15].

## Post types available through the API
- `topicType`: `STANDARD`, `EVENT`, `OFFER`, `ALERT` [1].
- `EVENT`/`OFFER` require `event` (title + schedule); `OFFER` adds `couponCode`, `redeemOnlineUrl`, `termsConditions`; `callToAction` ignored for OFFER [1][2].
- `ALERT` only `COVID_19`, "not always available for authoring" [1].
- CTA `actionType`: BOOK, ORDER, SHOP, LEARN_MORE, SIGN_UP, CALL (GET_OFFER deprecated) [1].
- Product posts cannot be created via API [2].
- Methods: create, get, list, patch, delete [1].
- Hotels may not create offer posts or mention deals [20].

## Caption / title / hashtag / mention limits
- `summary` length limit: not stated in API reference or help pages read [1][2][19] (commonly cited 1,500 characters: unverified).
- Posts with unverified phone numbers, emails, or social handles in text may be removed; use the CALL button instead [20].
- No hashtag or mention semantics in the schema [1].

## Media specs
- Post media: `media[]` of MediaItem where `sourceUrl` is the only supported field; media for posts must be uploaded from a URL (byte upload only for location media) [1][10].
- Photo guidelines: JPG or PNG, 10 KB to 5 MB, minimum 250x250 px, recommended 720x720 [21].
- Posts per help center can include photos or videos [19]; number of media items per post and post-video specs: not stated (unverified). Business Home beta (closed, US/UK) allows up to 10 photos per post, JPG/PNG/WEBP [22], which is not the API.

## Publish flow
- Single call `POST .../localPosts` with media `sourceUrl`; Google fetches the URL [1][10]. `state` then moves through `PROCESSING` → `LIVE` (or `REJECTED` for policy) [1]. Poll `get` to confirm.
- Photo fetch errors: `PHOTO_FETCH_FAILED`, `PHOTO_UPLOAD_FAILED` [16].

## Rate limits and how to read remaining quota
- Default 300 QPM per project for Business Profile APIs; 429 / RESOURCE_EXHAUSTED on breach [5].
- Business Information API also: 10 edits per minute per profile (cannot be increased) [5]. Whether that edit cap applies to v4 localPosts: unverified.
- Quota usage visible in Cloud Console quotas page [3]. No per-response quota headers documented (unverified).

## Native scheduling support
- Yes. `scheduledTime` (RFC 3339) sets when a post publishes; state `SCHEDULED` until then [1].
- Recurring posts: `event.recurrenceInfo` with `dailyPattern`/`weeklyPattern`/`monthlyPattern` and optional `seriesEndTime`; state `RECURRING` (added 2026-04-07) [1][7].
- UI: posts older than 6 months are archived unless a date range is set [19].

## Analytics fields available and delay
- Per-post insights are gone: `localPosts.reportInsights` support ended 2022-11-21, discontinued 2023-02-20, no replacement [6][12].
- Location-level only via Business Profile Performance API v1 (`fetchMultiDailyMetricsTimeSeries`, `getDailyMetricsTimeSeries`, monthly search keywords): BUSINESS_IMPRESSIONS_{DESKTOP,MOBILE}_{MAPS,SEARCH}, BUSINESS_DIRECTION_REQUESTS, CALL_CLICKS, WEBSITE_CLICKS, MESSAGING_CLICKS, BUSINESS_BOOKINGS, BUSINESS_FOOD_MENU_CLICKS (BUSINESS_CONVERSATIONS and BUSINESS_FOOD_ORDERS deprecated) [13]. Daily granularity; publication delay not stated (unverified).

## Webhooks
- My Business Notifications API via Cloud Pub/Sub [14]. Types: GOOGLE_UPDATE, NEW_REVIEW, UPDATED_REVIEW, NEW_CUSTOMER_MEDIA, DUPLICATE_LOCATION, VOICE_OF_MERCHANT_UPDATED (Q&A types dead since 2025-11-03) [14][6]. No post-state notifications; poll `localPosts.get` for LIVE/REJECTED.

## Data deletion / deauthorization requirements
- No pre-fetching, caching, indexing, or storing API content except limited performance caching: max 30 calendar days, stored securely [15].
- Google OAuth revocation ends refresh tokens [17]. No GBP-specific deauthorization callback documented (unverified).

## Known failure modes (forums / third-party)
- 0 QPM: project not approved; every call fails [3][5].
- 403 PERMISSION_DENIED on create for unverified locations or non-owner/manager users [23][24].
- `LOCATION_DISABLED_FOR_LOCAL_POST_API` error code exists; vendors report posting blocked for some chains (>10 locations) (third-party, unverified) [16][24].
- 403 "API has not been used in project … or it is disabled" when the v4 Google My Business API is not enabled/approved [25].
- Posts removed for contact details in text [20]; `REJECTED` state for policy violations [1].
- Testing-mode OAuth apps lose tokens after 7 days [17].

## Synthetic-content disclosure field
- None in the LocalPost or MediaItem schemas [1][11].

## Differences from the brief
- Brief: "local posts with photo, offer and event types." API types are STANDARD (what-the-UI-calls updates), EVENT, OFFER, plus legacy ALERT (COVID-19 only); product posts are API-blocked [1][2].
- Endpoint status: posts are still only on v4 `accounts.locations.localPosts`; there is no newer posts API. v4 localPosts is maintained (2026 updates) [1][6][7].
- Not in brief: native scheduling (`scheduledTime`) and recurring posts exist in the API [1][7]; per-post analytics were discontinued in 2023 [6]; post media must be a public URL Google can fetch [1][10].
- Access application confirmed: Basic API Access form, 60+ day verified profile with website, owner/manager email, 0 QPM until approved, 300 QPM after [3][5].
