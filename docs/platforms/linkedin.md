Checked: 2026-10-29

Doc URLs read (cited below as [n]):
1. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api (view li-lms-2026-10)
2. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema
3. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
4. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
5. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
6. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api
7. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api
8. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/ugc-post-api
9. https://learn.microsoft.com/en-us/linkedin/marketing/versioning
10. https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access?view=li-lms-2026-10
11. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview?view=li-lms-2026-10
12. https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review
13. https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin
14. https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
15. https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens
16. https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits
17. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-social-action-notifications
18. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics
19. https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics
20. https://learn.microsoft.com/en-us/linkedin/marketing/integrations/recent-changes
21. https://learn.microsoft.com/en-us/linkedin/marketing/data-storage-requirements
22. https://learn.microsoft.com/en-us/linkedin/marketing/restricted-use-cases
23. https://opentweet.io/answers/linkedin-api-403-on-rest-posts (third-party; LinkedIn has no public developer forum, so failure modes below come from vendor write-ups seen via search, unverified)
24. https://www.ayrshare.com/solutions/linkedin-api-error-401-invalid-grant-how-to-fix-token-expiration.md (third-party, via search)

API version current today: Marketing API version header `Linkedin-Version: 202610` (October 2026, latest) [9]. Versions are monthly and supported at least one year; 202511 sunsets 2026-11-16 [9][1]. Every call needs `Linkedin-Version: YYYYMM` and `X-Restli-Protocol-Version: 2.0.0`; missing or sunset version headers return errors [1][9]. Base path `https://api.linkedin.com/rest/` [9].

## Auth flow and scopes
- 3-legged OAuth 2.0 authorization code: `GET https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=…&redirect_uri=…&state=…&scope=…`; token at `https://www.linkedin.com/oauth/v2/accessToken` [14][15]. Members must accept all requested scopes together [14].
- Personal posting: `w_member_social` from the self-serve "Share on LinkedIn" product (add it under My Apps > Products) [13]. Author must be `urn:li:person:{id}` [1].
- Company Page posting: `w_organization_social` (member must be ADMINISTRATOR, DIRECT_SPONSORED_CONTENT_POSTER or CONTENT_ADMIN on the page) [1]; granted only via Community Management API (CMA) [10].
- CMA permission set: `r_1st_connections_size, r_basicprofile, r_organization_followers, r_organization_social, r_organization_social_feed, rw_organization_admin, w_member_social, w_member_social_feed, w_organization_social, w_organization_social_feed, r_member_profileAnalytics, r_member_postAnalytics` [10].
- `r_member_social` (read a member's own posts) is closed; LinkedIn is not accepting requests [11][1].

## Token lifetimes and refresh rules
- Access token: 60 days by default (`expires_in` 5,184,000 in sample) [14][15].
- Programmatic refresh tokens: only for approved Marketing Developer Platform partners; refresh token valid 365 days from the original grant and does not roll; each refresh yields a new 60-day access token; after 365 days the member must re-authorize [15].
- Self-serve Share on LinkedIn apps: no statement that they receive refresh tokens [13][15]; assume a re-consent every 60 days (unverified).
- Tokens about 500 chars; plan for 1,000+ [14][15]. LinkedIn may revoke tokens anytime; fall back to the OAuth flow [15].

## App review / access tiers and what is blocked until approved
- Share on LinkedIn (`w_member_social`): self-serve product, no review described [13].
- CMA: vetted. Only for "registered legal organizations for commercial use cases"; needs verified business email (personal email fails), legal name, address, website, privacy policy, and verification by a super admin of the org's LinkedIn Page [12].
- CMA must be requested on a new app with no other API products (request button is grayed out otherwise) [11]. A Share-on-LinkedIn app therefore cannot simply add CMA; create a separate app.
- Development tier (default after approval): 500 calls/app/24 h, 100 calls/member/24 h, no BATCH_GET, webhook push disabled; core use case must be built within 12 months [10][11].
- Standard tier: separate form plus high-resolution narrated screencast of every use case (OAuth consent, posting to a page, how comments and commenter data are shown, etc.) and test credentials [12]. Rejection at either tier means creating a new app and reapplying [12].
- LinkedIn may decline even if requirements are met [10].

## Post types available through the API
- Posts API (`POST /rest/posts`) organic: text, image, video, document, article, MultiImage, poll; carousels are sponsored-only; celebration posts cannot be created via external API [1][2].
- Reshares (`reshareContext.parent`), targeted organic posts for org pages (audience must exceed 300 members), dark posts (`feedDistribution: NONE`) [1].
- Article posts: no URL scraping; you must supply `source`, `title`, `description`, and a thumbnail image URN [1].
- Edit: `PARTIAL_UPDATE` on `commentary`, `contentCallToActionLabel`, `contentLandingPage`, `lifecycleState`, `adContext` [1]. Delete is idempotent; no batch delete [1].
- Posts API vs UGC: "The Posts API replaces the ugcPosts API" [1][8]. The ugcPosts deprecation applies "for partners with Marketing permissions only" [8]. The self-serve Share on LinkedIn guide still documents `POST https://api.linkedin.com/v2/ugcPosts` [13]. Whether a Share-on-LinkedIn-only app may call `/rest/posts`: not stated in docs (unverified; third-party guides say yes [23]).

## Caption / title / hashtag / mention limits
- Commentary limit: 3,000 characters ("maximum length of the text of a UGC Post is 3,000 characters") [8]. Posts API returns `FIELD_LENGTH_TOO_LONG` but does not restate the number [1]. Counting unit (code points vs UTF-16): unverified.
- Commentary uses `little` text: mentions `@[Name](urn:li:person:…)` or `@[Org](urn:li:organization:…)`; hashtags `#tag` or template `{hashtag|\#|tag}` [3].
- All reserved characters must be backslash-escaped even outside elements: `| { } @ [ ] ( ) < > # \ * _ ~` [3]. Unescaped characters are a common silent-truncation source (see failure modes).
- Mention text must match the entity's name (case-sensitive); org mentions need the full name, member mentions may match first, last, or full name; no match renders plain text [1].
- `altText` up to 4,086 chars (recommend < 120) [4][6]. Article `source` URL max 8,192; landing page max 2,000 [8].

## Media specs
- Images (`/rest/images?action=initializeUpload`): JPG, GIF, PNG; under 36,152,320 pixels; GIF up to 250 frames; synchronous upload not supported [4].
- MultiImage: 2 to 20 images, organic only [6].
- Video (`/rest/videos`): MP4; 3 s to 30 min; 75 KB to 500 MB per the spec section [5]. The same page lists `fileSizeBytes` max 5 GB for upload init [5] (conflict; use 500 MB for feed posts until verified). One caption file (SRT, English only), optional thumbnail [5].
- Documents: PPT, PPTX, DOC, DOCX, PDF; max 100 MB and 300 pages; `title` required [7][2].
- Codecs, aspect ratios, resolution for organic video: not stated in pages read (unverified; ad specs are linked from [5]).

## Publish flow
- Image: initializeUpload → PUT bytes to `uploadUrl` → poll `GET /rest/images/{urn}` until `AVAILABLE` → `POST /rest/posts` with `content.media.id` [4].
- Video: initializeUpload with `fileSizeBytes` → upload each 4 MB part (4,194,304-byte ranges) to its `uploadUrl`, save each ETag → `finalizeUpload` with `uploadToken` and ordered `uploadedPartIds` → poll for `AVAILABLE` (or `PROCESSING_FAILED` + `processingFailureReason`) → create post [5]. Upload URLs typically expire 30 days after init [5].
- Post states: create accepts only `PUBLISHED`; responses may show `PUBLISH_REQUESTED` (async processing) or `PUBLISH_FAILED` (edit required to retry) [1][2]. Post ID returned in `x-restli-id` header with 201 [1].

## Rate limits and how to read remaining quota
- Daily limits per application and per member, reset at midnight UTC; 429 when exceeded [16].
- Standard limits are not published; check the app's Analytics tab in the Developer Portal (shows endpoints called today) [16]. Admins get email alerts at 75% of app-level quota, 1 to 2 hours delayed [16].
- No rate-limit response headers documented [16] (unverified whether any exist).
- CMA Development tier: 500/app/day, 100/member/day [10].

## Native scheduling support
- None. Create accepts only `lifecycleState: PUBLISHED`; no publish-time field in the schema [1][2]. Your scheduler must call at the target time.

## Analytics fields available and delay
- Member posts (`r_member_postAnalytics`, CMA): `IMPRESSION`, `MEMBERS_REACHED`, `RESHARE`, `REACTION`, `COMMENT` [18]; newer creator metrics include `PROFILE_VIEW_FROM_CONTENT` [20]. From 202605 `metricType` in `/memberCreatorPostsAnalytics` responses is a string [20].
- Organization posts (`organizationalEntityShareStatistics`): `impressionCount`, `uniqueImpressionsCount`, `clickCount`, `engagement`, plus like/comment/share counts; rolling 12-month window only [19]. Video analytics: watch time, views, viewers [11].
- Share on LinkedIn alone gives no analytics read scope [13][10].
- Data latency: not stated in pages read (unverified).

## Webhooks
- Organization Social Action Notifications: webhook push for LIKE, COMMENT, SHARE etc. on Company Pages, PUBLIC posts only; requires `rw_organization_admin` per subscribing member; subscriptions die when the member's grant expires/revokes or they lose admin role [17].
- Disabled in CMA Development tier [10]. No webhooks for personal-profile posts in sources read.

## Data deletion / deauthorization requirements
- Storage caps: member social activity data 48 hours; most member profile data 24 hours; organization social activity six weeks (six months if that org authenticated into your app); org profile data eight weeks if authenticated, else only name and logo URL for 30 days [21][22].
- Member data only for managing Pages/Profiles in your app; never for ads, sales, recruiting, CRM enrichment [22]. No headless/fake accounts; do not use one individual profile to manage multiple customers [22].
- Further deletion obligations sit in the Marketing API Program Terms [21] (not read; unverified).

## Known failure modes (third-party; no official forum)
- 403 `ACCESS_DENIED` on `/rest/posts`: token issued before `w_member_social` was added (re-consent needed), or author set to an org URN with only member scope [23][1].
- 426 / version errors when `Linkedin-Version` is sunset (202511 sunsets 2026-11-16) [9][23].
- 401 `invalid_grant` at the 60-day mark for apps without programmatic refresh [24][15].
- Unescaped `little` reserved characters (for example `(`, `*`, `_`) breaking or truncating commentary [3].
- `PUBLISH_FAILED` after async processing requires an edit to retry [1].

## Synthetic-content disclosure field
- None in the Post schema [2]. Videos API has `templateName` and `linkbackContext` (third-party tool attribution, from 202602), which are attribution, not disclosure [5]. Recent changes list no disclosure field through 202610 [20].

## Differences from the brief
- Brief: "personal posting with member scope is straightforward." Mostly true for posting: `w_member_social` is self-serve [13]. Caveats: no refresh token for non-partner apps (60-day re-consent) [15]; no read-back of own posts (`r_member_social` closed) [11]; no personal post analytics without CMA [10].
- Brief: "company pages need Community Management API with application and approval." Confirmed, and stricter: legal-entity-only, business email, page super-admin verification, CMA must sit alone on a new app, Development tier 500 calls/app/day with webhooks off, Standard needs screencast [10][11][12].
- Posts vs UGC: Posts API (`/rest/posts`, versioned) replaces ugcPosts for Marketing-permission partners [1][8]; the self-serve Share on LinkedIn guide still shows `/v2/ugcPosts` [13]. Build on `/rest/posts` and keep the version header current (monthly releases, 1-year support) [9].

## How Own Your Post posts (2026-12-16)
- Personal profile only, through the self-serve products "Share on LinkedIn" (w_member_social) and "Sign In with LinkedIn using OpenID Connect" (openid, profile; GET /v2/userinfo gives `sub`, used as urn:li:person:{sub}).
- Follows the self-serve guide (https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin): POST /v2/assets?action=registerUpload, send the file to uploadUrl (PUT, as the guide's `curl --upload-file`), wait for GET /v2/assets/{id} to show AVAILABLE, then POST /v2/ugcPosts with header X-Restli-Protocol-Version: 2.0.0. Post id from the X-RestLi-Id header. Delete: DELETE /v2/ugcPosts/{url-encoded urn}.
- UGC text is plain (the `little` escaping applies to /rest/posts commentary only). 3,000 characters.
- One photo (JPEG, PNG, GIF) or one MP4 video per post; several photos are not sent, as the self-serve guide shows one media item.
- No refresh token: the 60-day end date is saved as token_expires_at, so the existing "expiring" alert fires a week before. An expired token asks the owner to connect again.
- Unverified until the first live test: that `sub` works as the person id for posting, and that PUT (not POST) is accepted by uploadUrl.
