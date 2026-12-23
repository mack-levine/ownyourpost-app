# Own Your Post API and webhooks (version 1)

Added 2026-12-02 (migration 0042). Status: tested (automated tests, no real platform); not yet deployed.

## Keys

An owner or admin makes a key under Settings, API and webhooks; where the business asks its owner to approve posts, only the owner can. A key belongs to one business and is shown once; Own Your Post keeps only its SHA-256. It is either read only, or read and write. It stops working when it is revoked, or when the person who made it is no longer an owner or admin of that business.

Send it on every call:

```
Authorization: Bearer sst_...
```

What a key can never do, whatever its scope: approve a post, agree to TikTok's terms, confirm child consent for a photo, delete a post, disconnect an account, or change billing. A post with a time made through the API always waits for a person to approve it in Own Your Post.

## Limits

120 calls a minute per key, 30 of them changes. Over the limit the answer is `429` with `Retry-After` in seconds.

## Errors

Every error is JSON: `{"error": {"code": "...", "message": "..."}}`. Codes: `unknown_key` (401), `read_only` (403), `unknown_post` (404), `post_in_flight`, `nothing_waiting`, `post_changed` (409), `rate_limited` (429), `bad_range`, `bad_time`, `bad_request` (400), `photo_too_big` (413), `photo_type` (415), and for a post Own Your Post refuses (422): `invalid_post` (with a `problems` list), `unknown_account`, `unknown_photo`, `platform_blocked`, `child_consent_needed`, `tiktok_needs_person`, `time_in_past`, `empty_caption` and the photo and video rules.

## Endpoints

All under `/api/v1/`. Times are ISO 8601 with a zone, answered in UTC.

| Call | Scope | What it does |
|---|---|---|
| `GET /accounts` | read | The business's accounts: `id`, `business` (the business's name), `platform`, `handle`, `name`, `postedBy` (`sentstamp` or `by_hand`), `needsReconnect`. |
| `GET /posts?from=&to=` | read | Posts timed in the window, posts that went out in it, and drafts with no time made in it. Default: 7 days back to 30 ahead; at most 93 days; at most 200 posts (`truncated` says when more were left out). |
| `GET /posts/{id}` | read | One post: `status`, `caption`, `scheduledAt`, `timezone`, `label`, `media`, and per account `status`, `caption`, `publishedAt`, `link` (the live post) and `problem`. |
| `POST /posts` | write | Makes a post. Body: `{"caption": "...", "scheduledAt": "2026-12-05T09:00:00-05:00" or null, "accounts": [{"id": "...", "caption": "own wording, optional"}], "media": ["media id", ...]}`. No time: a draft. A time: waits for approval. `201` with the post, and a `warnings` list when an X account's words have a link (X charges more for those); the post is saved either way. |
| `POST /posts/{id}/cancel` | write | Cancels what is still waiting on the post (draft, approval, scheduled, your turn). What went out stays. Refused while any part is going out. |
| `POST /media?alt=` | write | One JPEG or PNG as the request body (`Content-Type: image/jpeg` or `image/png`), up to 4,000,000 bytes. `alt` is the photo's description: plain text up to 1,000 characters, line breaks allowed, no other control characters. `201` with `media.id` for `POST /posts`. |

The same rules as the composer apply to `POST /posts`: the business's blocked platforms, the photo and video limits of each platform, and the child-consent rule. A business that asks for child consent refuses a photo nobody has confirmed in Own Your Post.

## MCP server for agents

`POST https://ownyourpost.io/mcp` (added 2026-12-06). Claude Code, Cursor, n8n and other agents that take a server address and a header can use it with the same key: `Authorization: Bearer sst_...`. It speaks MCP revision `2025-06-18` over Streamable HTTP with plain JSON answers (no batches, no server-sent stream; `GET` answers `405`).

| Tool | Scope | Same as |
|---|---|---|
| `list_accounts` | read | `GET /accounts` |
| `list_posts` (`from`, `to`) | read | `GET /posts` |
| `get_post` (`postId`) | read | `GET /posts/{id}` |
| `create_post` (`caption`, `accounts`, `scheduledAt`, `media`) | write | `POST /posts`: a draft, or a post that waits for a person to approve it |
| `cancel_post` (`postId`) | write | `POST /posts/{id}/cancel` |
| `add_photo_from_url` (`url`, `altText`, `accountId`) | write | `POST /media`: the server downloads one JPEG or PNG (https, public address, no redirect, up to 4,000,000 bytes, 15 seconds) and adds it to the library. A read-only key is refused before anything is downloaded. The photo goes into the business of `accountId`, which is needed when an app sign-in covers more than one business. Refusals: `photo_not_fetched`, `pick_business` |
| `add_video_from_url` (`url`, `accountId`, `altText`, `width`, `height`, `durationMs`) | write | The server downloads one MP4 or MOV video (https, public address, no redirect, up to 50 MB, 60 seconds), checks its type from its first bytes and adds it to the library. Pass `width`, `height` and `durationMs` when known so each platform's rules can be checked. A read-only key is refused before anything is downloaded. Refusals: `video_not_fetched`, `upload_wrong_type`, `bad_duration`, `pick_business` |
| `start_upload` (`filename`, `mime`, `bytes`, `accountId`) | write | Step 1 of uploading a file from disk: returns `upload.url`, `upload.ticket` and `upload.mediaId`. Takes MP4 or MOV videos up to 50 MB (52,428,800 bytes) and JPEG or PNG photos up to 4,000,000 bytes. The ticket lasts an hour. Refusals: `upload_type`, `upload_too_big`, `photo_too_big`, `extension_mismatch` |
| `finish_upload` (`ticket`, `altText`, `width`, `height`, `durationMs`) | write | Step 3, after the file's bytes were PUT to `upload.url` with its `content-type`: checks the size, the type from the first bytes and a photo's shape, then adds it to the library and returns `media.id`. A photo's width and height come from its own header. Calling it again with the same ticket answers with what was saved. Refusals: `upload_missing`, `upload_incomplete`, `upload_wrong_type`, `upload_expired`, `bad_duration` |

Every message needs a working key, including `initialize` and `tools/list`, and each one counts once against the key's limits (a write tool counts as a change). The API's refusals come back as tool results with `isError: true` and the same `{"error": {...}}` body, so an agent can read the problem and fix it. A bad or revoked key, the rate limit and a server fault stay HTTP errors (401, 429, 500). Requests from a web page on another site (an `Origin` header that is not this site) are refused.

A file on the agent's own disk, a video included, goes in three steps so its bytes never pass through a tool call: `start_upload`, then `PUT` the bytes to `upload.url` (for example `curl -sS -X PUT -H "content-type: video/mp4" --data-binary @reel.mp4 "<url>"`), then `finish_upload` with the ticket. A file at a public address can be copied with `add_photo_from_url` or `add_video_from_url` instead. `POST /media` still takes a photo's bytes directly with a key.

Verified live 2026-12-07 with a read-only key on Test Bakery (made for the check, then revoked): `initialize`, `tools/list`, `list_accounts` and `list_posts` answered; `create_post` came back `read_only` with `isError: true`; after Revoke the same key got 401.

### Sign-in with OAuth (built 2026-12-06, switched on 2026-12-07)

Claude's connector directory and ChatGPT's apps sign each person in instead of taking a pasted key. `/mcp` does this through Supabase Auth's OAuth 2.1 server (PKCE, dynamic client registration), migration 0046:

1. The app reads `/.well-known/oauth-protected-resource/mcp` (named in every 401 from `/mcp`), which points at Supabase Auth. That file answers 404 until the OAuth server is switched on, so no app is sent to a sign-in that does not exist.
2. Supabase Auth sends the person to `/oauth/consent`. They pick one business, or "All my businesses" (every business they are an owner or admin of at that moment, migration 0062), and either "read" or "read, save posts that wait for approval, and cancel posts that have not gone out".
3. That choice is saved as API key rows with `oauth_client_id` set, one per business picked, so the same scope, owner-or-admin check, 20-key cap and audit log apply in each business. If any business fails a rule, nothing is saved. Each shows under that business's Settings, API and webhooks as "Connected app", where Revoke takes that business out (and, for the person who connected it, makes the app ask again at its next sign-in). One connection per person per app; approving the app again replaces every row. Businesses joined later are not added.
   With more than one business, each call still counts once, against the connection (the business first by name). `list_accounts` and `list_posts` cover every business, and each account carries `business`. `get_post` and `cancel_post` find the post in whichever business holds it. `create_post` goes to the business that holds its accounts: accounts from two businesses are refused with `mixed_businesses`, and a media id works only in the business it was added to (`unknown_photo` otherwise).
4. A token Supabase Auth issues to an app goes through `oauth_app_token_hook`: role `anon`, audience `https://ownyourpost.io/mcp`, no email, phone or profile. `anon` reads and changes nothing in the database (checked on the live database 2026-12-06 and by a test). `/mcp` accepts only such tokens, and the web app treats a session holding one as signed out.

To switch it on (Supabase dashboard, by hand): Authentication, OAuth Server: enable, Authorization Path `/oauth/consent`, allow dynamic client registration. Authentication, URL Configuration: Site URL `https://ownyourpost.io`. Authentication, Hooks: Custom Access Token, Postgres function `public.oauth_app_token_hook`. All three together, then the live test below before any directory listing.

Live test before listing, passed 2026-12-07 (verified): a test client registered itself, the test person approved it on `/oauth/consent` for Test Bakery, read only, and a second sign-in went straight through. The token carried role `anon`, audience `https://ownyourpost.io/mcp`, no email. `/mcp` answered `initialize` and `list_accounts` and refused `create_post` as read only. The same token got empty lists from `/rest/v1/posts`, `workspaces`, `memberships` and `social_accounts`, 401 from `api_keys`, and as a web cookie `/settings` sent it to `/login`. Revoke in Settings: `/mcp` 401 and the refresh token refused. `/auth/v1/user` does give the app the person's email, which the consent page says.

## Webhooks

An owner or admin adds an `https://` address and picks events (only the owner, where the business asks its owner to approve posts). Own Your Post shows the address's signing secret once.

Events: `post.published`, `post.failed`, `post.needs_approval`, `account.needs_reconnect`, and `webhook.test` from the Send a test event button.

Each request is a POST with a JSON body:

```json
{ "id": "event id", "type": "post.published", "createdAt": "2026-12-02T15:00:00.000Z", "businessId": "...",
  "data": { "postId": "...", "account": { "id": "...", "platform": "x", "handle": "..." }, "status": "published",
            "scheduledAt": "...", "publishedAt": "...", "link": "https://...", "problem": null, "appLink": "https://.../posts/..." } }
```

`post.published` and `post.failed` come once per account; `post.needs_approval` once per post (`postId`, `caption`, `scheduledAt`, `appLink`); `account.needs_reconnect` carries `account` and `status`.

A Slack incoming-webhook address (`https://hooks.slack.com/services/...`) gets a one-line `{ "text": "..." }` message instead of this JSON, so the events read as plain sentences in the channel. Same events, same retries.

Headers: `OwnYourPost-Event`, `OwnYourPost-Delivery` (the same on every retry), `OwnYourPost-Attempt`, and

```
OwnYourPost-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" keyed with the secret>
```

To check it: compute the HMAC over the exact raw body, compare in constant time, and refuse a `t` more than 5 minutes from now. Use `id` to skip an event you already have; retries and Send again reuse it.

Answer `2xx` within 10 seconds. Anything else, a redirect, or no answer is a failure, tried again after 1, 5 and 30 minutes, then 2, 6, 12 and 24 hours: eight tries in about two days, then it gives up (Send again on the settings page). An address whose last 15 tries failed, the first more than a day ago, is turned off and the business gets an alert; events are not queued for it while it is off. Addresses must resolve only to public internet addresses, checked again on every send.
