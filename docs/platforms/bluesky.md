Checked: 2026-10-30 (full read 2026-10-29; the items under "Recheck 2026-10-30" were re-read before building the connector)

## Connector status (2026-10-30)
Built: `packages/connectors/src/bluesky`. Tested against a lexicon-shaped fake server (31 contract tests, plus the engine driving it). Not yet verified on a real account: run `npm run verify:bluesky` (instructions at the top of `packages/connectors/scripts/verify-bluesky.ts`). Not built: OAuth sign-in (needs the app's domain), Bluesky's video-service upload path, link cards.

## Recheck 2026-10-30
Read from the raw lexicon files in github.com/bluesky-social/atproto (com.atproto.*) and github.com/bluesky-social/bsky (app.bsky.*), plus bsky.network/docs/rate-limits and atproto.com/specs/xrpc.
- `createSession`: input `identifier`, `password`, optional `authFactorToken`; output `accessJwt`, `refreshJwt`, `handle`, `did`, optional `didDoc`, `active`, `status` (takendown, suspended, deactivated). Errors `AccountTakedown`, `AuthFactorTokenRequired`.
- `refreshSession`: authenticated with the refresh JWT; errors `AccountTakedown`, `InvalidToken`, `ExpiredToken`. No other endpoint documents which error name an expired access token produces, so the connector treats any 401 as "reconnect".
- `createRecord`: `repo`, `collection`, `record`, optional `rkey` (max 512), `validate`, `swapCommit`; returns `uri`, `cid`. Error `InvalidSwap`. What it returns when `rkey` already exists: not documented (the verify script checks it).
- `uploadBlob`: raw bytes, any content type; returns `blob`. Size and type are only checked when a record references the blob. Unreferenced blobs are deleted after a few minutes.
- `listRecords`: `limit` 1 to 100 (default 50), `cursor`, `reverse`. `getRecord` error `RecordNotFound`. `deleteRecord` needs `repo`, `collection`, `rkey`.
- `embed.images`: up to 4 images, each up to 2,000,000 bytes ("formerly limited to 1 MB"); `alt` is required (empty string allowed); `aspectRatio` is `{width, height}`, integers of at least 1. Supersedes the 1,000,000-byte figure above.
- Errors are JSON `{ error, message }`. A 429 may carry `Retry-After`; the rate-limit page names no other header, only the IETF draft (whose `RateLimit-Reset` the connector also reads).

Doc URLs read (cited below as [n]):
1. https://docs.bsky.app/docs/advanced-guides/posts (now 308-redirects to https://bsky.network/...; docs moved to "Bluesky Protocol Services")
2. https://bsky.network/docs/about-bluesky-content/posts
3. https://bsky.network/docs/about-bluesky-content/post-richtext
4. https://bsky.network/docs/about-bluesky-content/video
5. https://bsky.network/docs/bluesky-api/creating-a-post
6. https://bsky.network/docs/rate-limits
7. https://bsky.network/docs/oauth-client
8. https://bsky.network/docs/developer-guidelines
9. https://bsky.network/docs/jetstream-webhooks
10. https://atproto.com/specs/oauth
11. https://atproto.com/specs/permission
12. https://raw.githubusercontent.com/bluesky-social/atproto/main/lexicons/README.md (says canonical `app.bsky` lexicons now live in github.com/bluesky-social/bsky)
13. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/feed/post.json
14. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/richtext/facet.json
15. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/embed/images.json
16. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/embed/video.json
17. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/embed/gallery.json
18. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/embed/external.json
19. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/video/getUploadLimits.json and .../video/defs.json
20. https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/feed/defs.json
21. https://raw.githubusercontent.com/bluesky-social/atproto/main/lexicons/com/atproto/label/defs.json
22. https://github.com/bluesky-social/atproto/discussions/2656 (forum, via search)
23. https://github.com/blowdart/idunno.Bluesky/issues/559 (third-party SDK issue, via search)
24. https://github.com/bluesky-social/atproto/issues/3078 (forum, via search)
25. https://engadget.com/2244638/bluesky-now-supports-10-minute-videos-larger-file-sizes/ (news, via search; not official)

API version current today: AT Protocol has no global API version; endpoints are versionless XRPC methods defined by Lexicons [12][13]. Canonical `app.bsky.*` Lexicons moved to the `bluesky-social/bsky` repo (seeded 2026-07-14 per its commit history) [12]. Developer docs moved from docs.bsky.app to bsky.network [1].

## Auth flow and scopes
- Two sanctioned paths: OAuth, or app passwords. Bluesky: "Applications with their own end-user login flow should implement OAuth"; app passwords are for single-purpose tools such as bots and CLIs [7]. A multi-user scheduler should use OAuth.
- atproto OAuth requirements: authorization-code grant only; PKCE S256 mandatory (`plain` forbidden); PAR mandatory for all clients; DPoP mandatory with server nonces (nonce lifetime max 5 min); `client_id` is the HTTPS URL of your public client-metadata JSON; no `client_secret` [10].
- Confidential clients authenticate with `private_key_jwt` (ES256) and refresh tokens are bound to that key; public clients have no key [10].
- Scopes: `atproto` (required) plus `transition:generic` (equals app-password level, no account management); `transition:chat.bsky` for DMs; `transition:email` [10]. Transitional scopes are slated for removal [10].
- Granular permissions spec: `repo:<collection>?action=create|update|delete`, `blob:<mime>` (e.g. `blob:image/*`), `rpc:`, `account:`, `identity:`, `include:<permission-set>`; example for posting: `repo:app.bsky.feed.post?action=create blob:image/*` [11]. Bluesky publishes its permission sets under the `bsky-lexicons.bsky.social` identity [7]. Whether the Bluesky PDS enforces granular scopes in production today: unverified.
- App password path: `com.atproto.server.createSession` with handle + app password (examples in [5]); `createSession` limited to 30/5 min and 300/day per account [6].

## Token lifetimes and refresh rules
- Access tokens "should be less than 30 minutes"; 15 min max if not individually revocable, 5 min recommended [10].
- Public clients: session and each refresh token limited to 2 weeks [10].
- Confidential clients: overall session may be unlimited; each refresh token limited to 180 days [10].
- Refresh tokens are generally single-use; lock to avoid concurrent refresh [10]. Use a confidential client (server-side key) for a scheduler so sessions survive beyond 2 weeks [10].
- Exact values used by Bluesky's own PDS: unverified (spec gives maxima/recommendations).

## App review or access-tier requirements
- None. No app registration or review; the client-metadata URL is the client identity [10]. Must follow Developer Guidelines; violations can suspend access [8].
- Hosted accounts must have a verified email to upload video [4].

## Post types available through the API
- Record `app.bsky.feed.post` via `com.atproto.repo.createRecord` (Go example `RepoCreateRecord`) [5][13].
- Embeds: `app.bsky.embed.images`, `.video`, `.gallery`, `.external` (link card), `.record` (quote post, also lists/feeds), `.recordWithMedia` [13][2].
- Replies need `reply.root` and `reply.parent` strong refs (uri+cid) [2][13]. Threads = chained replies.
- `app.bsky.embed.gallery`: up to 20 items in schema, clients should enforce a soft limit of 10; image items require `alt` and `aspectRatio` [17]. Whether the official app renders gallery posts today: unverified.

## Caption / hashtag / mention limits and counting
- Post `text`: max 300 graphemes and max 3,000 bytes (UTF-8) [13].
- Facets (`app.bsky.richtext.facet`): `index.byteStart` inclusive / `byteEnd` exclusive, UTF-8 byte offsets (not code points, not graphemes); features `#mention` (`did`), `#link` (`uri`), `#tag` (`tag` max 64 graphemes / 640 bytes) [3][14]. Facets must not overlap [3].
- Client must build facets; links and mentions are not auto-detected server-side; resolve handles to DIDs first [3][5]. Use `RichText.detectFacets` in `@bsky/sdk` (do not use JS `.slice()` indexes) [3][5].
- Post-level `tags` array: max 8, each max 64 graphemes [13]. `langs`: max 3 [13].
- Link cards are client-built: fetch title/description yourself and upload the thumbnail blob [5][18].

## Media specs
- Images: up to 4 per post; each blob `image/*` max 2,000,000 bytes per Lexicon [15][5]. The posts guide prose says 1,000,000 bytes [2] (conflict; Lexicon is the schema of record). `alt` required in schema; `aspectRatio` optional [15]. Strip metadata before upload [5].
- Link-card thumb: max 1,000,000 bytes [18].
- Video: one `video/mp4` per post, blob max 300,000,000 bytes; captions up to 20 VTT files, 20,000 bytes each; `aspectRatio` required by guide; `presentation` `default` or `gif` [16][4].
- Video duration: not in official docs read; news reports a 10-minute limit from late August 2026 [25] (unverified).
- Daily video quota: `app.bsky.video.getUploadLimits` returns `canUpload`, `remainingDailyVideos`, `remainingDailyBytes` [19]; numeric caps not published [4].
- PDS blob upload max 52,428,800 bytes (50 MB) per blob [6].

## Publish flow
- Images: `com.atproto.repo.uploadBlob` → reference blob in embed → `createRecord` (one call per blob, then one for the post) [5].
- Video (recommended, async): `com.atproto.server.getServiceAuth` (aud = PDS DID, `lxm` `com.atproto.repo.uploadBlob`, ~30 min expiry) → `app.bsky.video.uploadVideo` at `https://video.bsky.app` → poll `app.bsky.video.getJobStatus` until a blob is returned (states JOB_STATE_CREATED → ENCODING → ENCODED → SCANNING → SCANNED → UPLOADING → UPLOADED → COMPLETED or FAILED; failure codes validation_failure, encoding_failure, pds_upload_failure, pds_upload_unsupported_blob_size, generic_failure) → `createRecord` [4][19]. `already_exists` error still returns the prior blob [4].
- Simple video path: `uploadBlob` with `video/mp4`; processing starts only after posting, so video may appear missing for seconds [4].

## Rate limits and how to read remaining quota
- Writes per account: 5,000 points/hour and 35,000 points/day; CREATE 3, UPDATE 2, DELETE 1 (max 1,666 creates/hour, 11,666/day) [6].
- All PDS endpoints: 3,000 requests per 5 min per IP [6]. AppView limits unpublished ("generous") [6].
- 429 on limit; headers follow an IETF RateLimit draft [6]. Exact header names (`RateLimit-Limit`, `-Remaining`, `-Reset`, `-Policy`): unverified.

## Native scheduling support
- None. `createdAt` is a required client timestamp, not a publish time; docs do not cover scheduling or backdating [2][5][13]. Your scheduler posts at the target time.

## Analytics fields available and delay
- No analytics API. Public counts only on `postView`: `likeCount`, `repostCount`, `replyCount`, `quoteCount`, `bookmarkCount` [20]. No impressions/reach. Counts are AppView-indexed (near real time; exact delay unverified).

## Webhooks
- No official webhook service. Jetstream (WebSocket firehose, filterable by `dids`/`collections`) plus your own forwarder is the documented pattern [9].

## Data deletion / deauthorization requirements
- "All services must have a method for deleting content a user has requested to be deleted" [8]. Deleting a post = `com.atproto.repo.deleteRecord` (not covered in the guide read; unverified detail).
- Guidelines prohibit automated or bulk interactions and automated follower/interaction generation [8]. Keep public contact details current, including a monitored email [8].
- Deauthorization callback: none documented (unverified). Users revoke OAuth sessions/app passwords in account settings (unverified).

## Known failure modes (forums)
- DPoP nonce must be sent on every token-bearing request; PAR without a nonce returns 400 "requires nonce in DPoP proof" [22][24].
- Refresh racing a DPoP nonce update can permanently break a session (single-use refresh token reused) [23].
- Public-client sessions end at 2 weeks; one commenter reports longer refresh lifetimes after switching to a key-based (confidential) client [22][10].
- Facet offsets computed in UTF-16/code points instead of UTF-8 bytes misplace links (docs warning) [3].
- Video upload refused when the account email is unverified [4].

## Synthetic-content disclosure field
- None. Post `labels` accepts self-labels (`com.atproto.label.defs#selfLabels`, max 10 values) [13][21]. Known global values: `!hide`, `!warn`, `!no-unauthenticated`, `porn`, `sexual`, `nudity`, `graphic-media`, `bot` [21]. No generated/synthetic-media value exists.

## Differences from the brief
- OAuth vs app passwords: OAuth is now the stated path for any app with its own login flow; app passwords are for bots/CLIs [7]. For a multi-user product, use OAuth (confidential client).
- Grapheme limit: 300 graphemes, plus a 3,000-byte cap the brief omitted [13].
- Facets: UTF-8 byte offsets confirmed, end-exclusive, no overlap, client-computed [3][14].
- Blobs: images 4 per post at 2,000,000 bytes each (guide prose says 1,000,000) [15][2]; video 300,000,000 bytes per Lexicon [16]; duration 10 min is news-reported only [25]; daily video caps exist but are only readable via `getUploadLimits` [19].
- New since brief: `app.bsky.embed.gallery` Lexicon (soft cap 10 images) [17]; docs moved to bsky.network [1]; Lexicons moved to `bluesky-social/bsky` [12]; granular OAuth permission specs [11].

## 2026-11-09: app-password connect in the app

- Read 2026-11-09: https://atproto.com/specs/xrpc. It still describes `createSession` with an app password, calls it the legacy authentication scheme and OAuth the primary one, and gives no end date. It says access tokens are short-lived and refreshed "every couple minutes"; it does not state the refresh token's lifetime or whether refresh tokens are single-use (unverified; the code treats them as single-use, the stricter reading).
- docs.bsky.app now redirects to bsky.network; the session and rate-limit pages there returned no readable content to an automated fetch on this date, so the limits in the notes above (30 sign-ins per 5 minutes, 300 a day) are as checked 2026-10-30, not re-read.
- Difference from the 2026-10-30 plan: the Accounts page now connects an account with an app password (used once, never stored; only the session tokens are kept, encrypted). OAuth remains the plan for a multi-user launch.
- Unverified on a real account: sign-in, the first post, and token refresh. The fake-server tests cover all three.

## 2026-12-02: post numbers

- Read from https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/feed/getPosts.json and .../feed/defs.json (docs.bsky.app redirects to a root page; the rate-limit page there was empty to an automated fetch).
- `app.bsky.feed.getPosts`: `uris`, at most 25 per call; no sign-in needed by the lexicon. `postView` counts are all optional integers: `likeCount`, `repostCount`, `replyCount`, `quoteCount`, `bookmarkCount`. `viewCount` exists but only for the signed-in author and only from 100; SentStamp reads the public AppView, so it never gets it.
- What happens to a URI that is not found is not documented; SentStamp leaves such posts out.
- Mapping: likes `likeCount`, comments `replyCount`, shares `repostCount` + `quoteCount` (both needed), saves `bookmarkCount`.

Status: tested against a lexicon-shaped fake. Unverified on a real account.

## Re-read 2026-12-14: delete a post (enabled)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://raw.githubusercontent.com/bluesky-social/atproto/main/lexicons/com/atproto/repo/deleteRecord.json (the docs.bsky.app page now redirects to a landing page).
- Call: `com.atproto.repo.deleteRecord` with repo, collection `app.bsky.feed.post` and the record key. The lexicon says "Delete a repository record, or ensure it doesn't exist", so a post already gone succeeds. Only listed error: InvalidSwap (not used; no swap fields sent).
- Same app-password session as posting; no extra permission.
- A thread is deleted last part first, then the first part (overrides.threadPosted).
