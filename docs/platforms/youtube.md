Checked: 2026-12-14 (first read 2026-10-29; the re-read for the upload connector is at the end)

Doc URLs read (cited below as [n]):
1. https://developers.google.com/youtube/v3/docs/videos/insert
2. https://developers.google.com/youtube/v3/docs/videos
3. https://developers.google.com/youtube/v3/determine_quota_cost
4. https://developers.google.com/youtube/v3/revision_history
5. https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits
6. https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
7. https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps
8. https://developers.google.com/identity/protocols/oauth2
9. https://developers.google.com/youtube/terms/developer-policies
10. https://developers.google.com/youtube/v3/guides/push_notifications
11. https://developers.google.com/youtube/analytics/data_model
12. https://support.google.com/youtube/answer/12779649 (Shorts)
13. https://support.google.com/youtube/answer/71673 (length/size)
14. https://support.google.com/youtube/answer/1722171 (encoding)
15. https://developers.google.cn/youtube/v3/docs/videos/insert (older mirror still carrying the 2020 private-lock text; via search)
16. https://www.ayrshare.com/solutions/how-to-bypass-the-youtube-10k-unit-limit-fixing-the-403-quota-exceeded-error.md and https://singhamandeep.com/uploadlimitexceeded/ (secondary, failure modes only; via search)

API version current today: YouTube Data API v3 [1]; latest revision entry 2026-10-15 [4]. Analytics via YouTube Analytics API [11].

## Auth flow and scopes/permissions
- Google OAuth 2.0 web server flow; `access_type=offline` for refresh tokens; `include_granted_scopes=true` for incremental auth; revoke at `https://oauth2.googleapis.com/revoke` [7].
- Upload scopes accepted by `videos.insert`: `youtube.upload`, `youtube`, `youtubepartner`, `youtube.force-ssl` [1]. Other: `youtube.readonly`, `youtube.channel-memberships.creator`, `youtubepartner-channel-audit` [7]. Analytics scope name: not on pages read (unverified).
- Public apps using scopes that permit access to certain user data "must complete a verification process" (Google OAuth verification) [7]; which YouTube scopes are classed sensitive vs restricted: unverified.

## Token lifetimes and refresh rules
- Access token: limited lifetime, `expires_in` in response (sample 3920 s) [7][8].
- Refresh tokens stop working when: user revokes; unused 6 months; account exceeds 100 live refresh tokens per client (oldest silently invalidated); time-based access expires [8].
- Projects with external user type in "Testing" status get refresh tokens that expire in 7 days [8].

## App review or audit requirements and what is blocked until approved
- Quota above default requires a compliance audit via the Audit and Quota Extension Form; re-audits within 12 months use the same form; no stated turnaround [5].
- Private lock for unverified projects: current docs state "Videos uploaded from unverified API projects are not restricted to private viewing mode" [1][2]. No revision-history entry records the change [4]; older mirrors still say projects created after 2020-07-28 are locked private [15]. Treat as lifted but confirm with a real test upload (unverified in practice).
- Google OAuth verification still gates public users for sensitive scopes [7].

## Post types available through the API
- Video upload via `videos.insert` (long-form; Shorts are classified by YouTube, no Shorts field on `videos.insert` [1]). Thumbnails via `thumbnails.set`, captions via `captions.insert` [3]. Community posts: not in Data API pages read (unverified).
- Shorts: up to 3 minutes, square or vertical [12].

## Caption, title, hashtag and mention limits
- `snippet.title` max 100 characters; `snippet.description` max 5000 bytes; neither may contain `<` or `>` [2].
- `snippet.tags[]` max 500 characters total [2]. Hashtag/mention caps in description: not documented (unverified).

## Media specs
- MIME `video/*` or `application/octet-stream`; up to 256 GB [1]; 256 GB or 12 hours, whichever is less [13].
- Accounts not phone-verified: 15 minutes max; verified accounts longer [13].
- Recommended: MP4 fast start; H.264 High Profile, progressive, closed GOP half frame rate, 4:2:0; AAC-LC/Opus 48 kHz; native frame rate (24-60); 1080p SDR 8 Mbps (24-30 fps) / 12 Mbps (48-60 fps); 16:9 standard, vertical/square accepted; BT.709 [14].
- Thumbnails up to 50 MB since 2026-09-14 [4].

## Publish flow
- Resumable upload: POST `.../upload/youtube/v3/videos?uploadType=resumable&part=...` with metadata and `X-Upload-Content-Length`/`-Type` -> session URI in `Location` -> PUT bytes -> 201. Resume after drop or 500/502/503/504 by PUT with `Content-Range: bytes */SIZE` (308 shows `Range`); expired session returns 404. Chunks must be multiples of 256 KB (chunking discouraged) [6].
- Async processing: read `status.uploadStatus` (deleted, failed, processed, rejected, uploaded), `failureReason`, `rejectionReason`, `processingDetails.processingStatus` (failed, processing, succeeded, terminated) via `videos.list` [2].

## Rate limits and how to read remaining quota
- Since 2026-06-01, `videos.insert` and `search.list` have their own buckets [4]. Defaults: `videos.insert` 100 calls/day at 1 unit each; `search.list` 100 calls/day; all other methods 10,000 units/day [3][5].
- Other costs: `videos.update` 50, `thumbnails.set` 50, `captions.insert` 400, `playlistItems.insert` 50, `videos.list` 1, `channels.list` 1 [3]. `videos.batchGetStats` 1 unit in its own 10,000/day bucket (2026-06-03) [4].
- Before 2026-06-01: upload cost fell from about 1600 to about 100 units on 2025-12-04 [4].
- Reset at midnight Pacific [3]. No remaining-quota header documented; usage is visible in Google Cloud Console (unverified, not on pages read).
- Separate per-channel cap: `uploadLimitExceeded` (400) [1].

## Native scheduling support
- Yes: set `status.publishAt` on insert or update [1][2]. Requirement that `privacyStatus` be `private` for `publishAt` to apply: not confirmed on pages read (unverified).

## Analytics fields and delay
- Data API `videos.list` `statistics` (viewCount etc.) for near-real-time counts; views counted when playback starts across long-form, Live and Shorts since 2026-08-24/27 [2][4][11].
- Analytics API: views, estimatedMinutesWatched, likes/dislikes, ad and revenue metrics; dimensions day, deviceType, video, playlist, channel, country; channel and content-owner reports; latency 48-72 hours; 1 quota unit per request [11]. Full metric list on a separate page (not read).

## Webhooks offered
- PubSubHubbub/WebSub via `https://pubsubhubbub.appspot.com`, topic `https://www.youtube.com/xml/feeds/videos.xml?channel_id=CHANNEL_ID`; notifies uploads and title/description updates; Atom payload with `yt:videoId`, `yt:channelId` [10]. No processing-complete event; lease/resubscribe rules not stated (unverified).

## Data deletion / deauthorization callback requirements
- No callback mechanism in pages read. Policy duties instead: privacy policy linking Google Privacy Policy and `https://security.google.com/settings/security/permissions`; delete data within 7 days of in-app revocation or user deletion request, within 30 days of revocation via Google settings; delete or refresh stored data every 30 days; re-check authorization every 30 days for stored analytics [9].
- Uploads must be user-initiated with express prior consent; no automated uploads without "prior specific and express consent" [9]. Scheduled posts therefore need explicit per-post consent (interpretation, not stated verbatim).

## Known failure modes (developer forums)
- `quotaExceeded` 403 under the old 10,000-unit model; most third-party guidance still assumes 1600-unit uploads [16][3].
- `uploadLimitExceeded` is a per-channel cap independent of project quota [1][16].
- Videos locked private from unverified projects cannot be appealed; must re-upload (2020-era rule, still reported by vendors) [15][16].
- Refresh tokens dying after 7 days while the OAuth consent screen is in Testing [8].

## Synthetic-content disclosure
- `status.containsSyntheticMedia` boolean, settable on `videos.insert` and `videos.update` (added 2024-10-30), lets the channel owner disclose realistic altered or synthetic content [2][4].

## Differences from the brief
- Upload cost vs default quota: the old 1600-of-10,000 model is gone. Today `videos.insert` costs 1 unit in its own bucket of 100 calls/day, separate from the 10,000-unit general bucket [3][4].
- Unverified uploads locked private: current reference says they are not restricted [1][2]; change date unrecorded [4]; verify with a live test before relying on it.
- Shorts cap: 3 minutes, square or vertical [12]; no API flag to mark a Short [1].
- Not in brief: 7-day refresh token expiry in OAuth Testing mode [8]; 15-minute limit for unverified channels [13]; 7/30-day deletion duties [9]; new `brandPartner` part (2026-07-07) [4].

## Re-read 2026-12-14, for the upload connector

Pages read today (cited as [R1]-[R7]):
- R1. https://developers.google.com/youtube/v3/docs/videos/insert
- R2. https://developers.google.com/youtube/v3/docs/videos
- R3. https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
- R4. https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps and https://developers.google.com/identity/protocols/oauth2/web-server
- R5. https://developers.google.com/youtube/v3/docs/channels/list
- R6. https://developers.google.com/youtube/v3/determine_quota_cost
- R7. https://developers.google.com/youtube/terms/developer-policies

What the connector relies on:
- `videos.insert` takes `youtube.upload` (also `youtube`, `youtubepartner`, `youtube.force-ssl`). 1 unit from its own upload bucket, default 100 a day and 100 a minute per project [R1][R6]. Endpoint `https://www.googleapis.com/upload/youtube/v3/videos`, up to 256 GiB, `video/*` or `application/octet-stream` [R1].
- `status.privacyStatus` is `public`, `unlisted` or `private`; left out on insert, the video is public [R1][R2]. Own Your Post never leaves it out: the approving person picks one, none preselected.
- `status.selfDeclaredMadeForKids` is settable on insert [R2]; the page does not say it is required or what happens when it is missing. Own Your Post always sends the person's answer.
- `status.containsSyntheticMedia` discloses realistic altered or synthetic content; echoed in write responses, not returned by `videos.list` [R2]. Sent as false unless the owner ticks it for that post.
- `status.publishAt` needs `privacyStatus: private` and a never-published video [R2]. Not used: Own Your Post uploads at the post's time.
- Unverified API projects: "not restricted to private viewing mode" [R2]. Still to confirm with a real upload.
- Title max 100 characters, description max 5,000 characters, neither may contain `<` or `>` [R2]. The October notes said 5,000 bytes for the description; the page now says characters. The connector keeps the stricter byte count.
- `status.uploadStatus`: uploaded, processed, failed, rejected, deleted; `processingDetails.processingStatus`: processing, succeeded, failed, terminated; failure and rejection reasons listed [R2].
- Resumable upload: POST `?uploadType=resumable&part=...` with JSON metadata, `X-Upload-Content-Length` and `X-Upload-Content-Type`; 200 with the session URI in `Location`; PUT the bytes with matching `Content-Length` and `Content-Type`; 201 with the video. After a lost answer or a 500/502/503/504, an empty PUT with `Content-Range: bytes */SIZE` returns the finished video or 308 with the bytes received. An expired session answers 404 [R3].
- `notifySubscribers` defaults to true [R1]; left at the default.
- OAuth web server flow: `https://accounts.google.com/o/oauth2/v2/auth` with `access_type=offline` for a refresh token, `prompt=consent`, `include_granted_scopes=true`; code exchanged at `https://oauth2.googleapis.com/token`; granular consent is on by default, so the granted `scope` list must be checked; revoke at `https://oauth2.googleapis.com/revoke` [R4]. A refresh answer carries a new access token; the sample shows no new refresh token [R4].
- `channels.list` with `mine=true` takes `youtube.readonly` (or `youtube`, `youtubepartner`, `youtube.force-ssl`, `youtubepartner-channel-audit`), not `youtube.upload` [R5]. `videos.list` and `playlistItems.list` cost 1 unit each from the 10,000-unit pool; quotas reset at midnight Pacific [R6].
- Policy: the user "must expressly consent" to actions before they run (III.E.3.d); no automated uploads "without the user's prior specific and express consent" (III.I.2); users keep "final control" over what is published (III.C.3); delete data within 7 days of a revocation through the app and 30 days through Google's page (III.D.2.c); refresh or delete stored data every 30 days (III.E.4.c); privacy policy must link Google's Privacy Policy and explain revoking at Google's security settings page (III.A.2) [R7].

Differences from earlier notes and the brief:
- Scopes: the connector asks for `youtube.upload` and `youtube.readonly`, not upload alone, because only the second lets Own Your Post check which channel signed in and read an upload's processing state.
- Description limit is now stated in characters [R2] (was read as bytes).
- Consent: every automatic YouTube post waits for a person's approval in Own Your Post, whoever wrote it (owner, staff, API key, agent). That approval, with the privacy and made-for-kids choices, is the per-upload consent. Any later change to the words, video or time takes it back.
- Not yet checked live: whether a project still in Testing can upload public videos, whether unverified-app uploads stay public, the exact per-channel `uploadLimitExceeded` size, and whether the uploads playlist lists private videos to their owner (used to look for an upload whose answer was lost).

## Re-read 2026-12-14: delete a video (not enabled, fallback)

- Source: https://developers.google.com/youtube/v3/docs/videos/delete. Needs `youtube`, `youtubepartner` or `youtube.force-ssl`; sign-in asks only `youtube.upload` and `youtube.readonly`, which are not listed.
- No new scope was added, so videos are deleted by the owner in YouTube Studio, then marked as removed on the post page.

## Post numbers (read 2026-12-14)

- Sources: https://developers.google.com/youtube/v3/docs/videos, https://developers.google.com/youtube/v3/docs/videos/list and https://developers.google.com/youtube/v3/determine_quota_cost, read 2026-12-14.
- `videos.list` with `part=statistics` takes up to 50 ids and costs 1 quota unit (default 10,000 units a day).
- `statistics` fields are strings: `viewCount`, `likeCount`, `commentCount`. `favoriteCount` is deprecated (always 0 since 2015-08-28); `dislikeCount` is private.
- `youtube.readonly`, which sign-in already asks for, covers the channel's own videos.
- Own Your Post saves views = `viewCount`, likes = `likeCount`, comments = `commentCount`, and leaves out any field that is missing (hidden likes, comments turned off).
- Tested against a fake only; no real YouTube read yet.
