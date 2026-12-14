Checked: 2026-12-02 (official docs at docs.joinmastodon.org, read in full for the items below)

## Connector status (2026-12-02)
Built: `packages/connectors/src/mastodon`. Tested against a doc-shaped fake (no network). Not verified on a real account.
Posts words, 1 to 4 photos, or one video. Words alone, photos, or one video, never photos and a video together.

## How an account connects
Each Mastodon server is its own service, so SentStamp registers itself once per server with `POST /api/v1/apps` the first time an owner on that server connects, and keeps the server's client ID and secret (sealed) in `mastodon_apps` (migration 0041). The owner then approves SentStamp on their own server's screen (`/oauth/authorize`). SentStamp never sees a password. No app review exists: any server accepts a registration.
The server is the part after the second `@` in the handle (`pinehill@mastodon.social`). SentStamp only talks to a server whose every address is public (`apps/web/src/lib/public-fetch.ts`).

## Facts read
URLs read (2026-12-02):
1. https://docs.joinmastodon.org/methods/apps/ (updated 2026-05-01)
2. https://docs.joinmastodon.org/methods/oauth/ (updated 2026-10-19)
3. https://docs.joinmastodon.org/spec/oauth/
4. https://docs.joinmastodon.org/methods/statuses/
5. https://docs.joinmastodon.org/methods/media/ (updated 2026-05-01)
6. https://docs.joinmastodon.org/methods/accounts/
7. https://docs.joinmastodon.org/methods/instance/
8. https://docs.joinmastodon.org/api/rate-limits/
9. https://docs.joinmastodon.org/entities/Status/
10. https://docs.joinmastodon.org/entities/MediaAttachment/

- `POST /api/v1/apps` [1]: form `client_name`, `redirect_uris`, `scopes` (space separated), `website`. Answer: `client_id`, `client_secret`, `client_secret_expires_at` (0 in the examples, added in 4.4.0). "Mastodon only supports provisioning confidential clients".
- Authorize [2]: `GET /oauth/authorize` with `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`. PKCE (S256) is supported since 4.3.0 and recommended; SentStamp does not use it yet (confidential client; the signed state and a browser cookie tie the return to the person who started it).
- Token [2]: `POST /oauth/token` with `grant_type=authorization_code`, `code`, `client_id`, `client_secret`, `redirect_uri`. Answer `access_token`, `token_type`, `scope`, `created_at`. No `expires_in` and no refresh token in the docs: the token is treated as not expiring.
- Scopes SentStamp asks for: `write:statuses write:media read:accounts`. Revoke: `POST /oauth/revoke` (client ID, secret, token); SentStamp leaves revoking to the owner (server settings, Authorized apps).
- `GET /api/v1/accounts/verify_credentials` [6]: needs `read:accounts` or `profile`; answers `id`, `username`, `acct`.
- `POST /api/v2/media` [5]: multipart `file`, `description` (alt text), `focus`. 200 = processed; 202 = still processing (`url` null). Since 4.0.0 small images answer 200, video answers 202. `GET /api/v1/media/:id` answers 206 while processing, 200 when ready.
- `POST /api/v1/statuses` [4]: `status`, `media_ids[]`, `visibility`, `language`, `sensitive`, `spoiler_text`. Header `Idempotency-Key`: "Idempotency keys are stored for up to 1 hour." Answer: Status with `id`, `url` (nullable), `uri`, `created_at`.
- `GET /api/v1/statuses/:id`; `DELETE /api/v1/statuses/:id` (30 per 30 minutes).
- Instance limits [7], `GET /api/v2/instance`, mastodon.social's values (the docs do not call them defaults): `max_characters` 500, `max_media_attachments` 4, `characters_reserved_per_url` 23, `description_limit` 1500, `image_size_limit` 16,777,216, `image_matrix_limit` 33,177,600, `video_size_limit` 103,809,024, `video_frame_rate_limit` 120, `video_matrix_limit` 8,294,400. Supported types include image/jpeg, png, gif, webp, heic, avif, video/mp4, webm, quicktime.
- Rate limits [8]: 300 calls per 5 minutes per account; media uploads 30 per 30 minutes (the page names `/api/v1/media`; for v2 unconfirmed). Headers `X-RateLimit-Limit`, `-Remaining`, `-Reset`.
- Errors: `{"error": "..."}`; 401 bad token, 404 not found, 422 validation. 429 and 503 are not documented for statuses or media; the connector treats them as rate limit and server error anyway.

## Choices and differences
- Limits are mastodon.social's. Another server may allow more words or photos; SentStamp uses the smaller figures. unverified for other servers.
- Words are counted as graphemes up to 500. Mastodon counts every link as 23; SentStamp counts the whole link, which is stricter. unverified: how Mastodon counts emoji.
- Mixing photos and a video in one post: not stated in the pages read. SentStamp never does it.
- A video is waited for (`GET /api/v1/media/:id`) for up to 60 seconds before the post is made. If it is still not ready, nothing is posted and the run tries again.
- No `visibility` is sent: the account's own default applies (Codex review, 2026-12-02).
- Every post carries `Idempotency-Key` (the engine's key), so a resend inside an hour returns the same post. A lost answer is still handed to a person (`canFindExisting = false`): the engine does not resend an answer that may have posted, and the status words come back as HTML, so searching by words is unreliable.
- Numbers (`replies_count`, `reblogs_count`, `favourites_count`) are on the Status; not collected here.

## Re-read 2026-12-14: delete a post (enabled)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://docs.joinmastodon.org/methods/statuses/ (Delete a status).
- Call: `DELETE /api/v1/statuses/:id`, scope `write:statuses` (already asked for). Returns the deleted status; 404 "Record not found" when it is gone, which counts as deleted.
- A thread is deleted last part first, then the first part.

## Post numbers (read 2026-12-14)

- Sources: https://docs.joinmastodon.org/entities/Status/ (page last updated 2026-05-22) and https://docs.joinmastodon.org/methods/statuses/, both read 2026-12-14.
- Status counts, all integers: `favourites_count` and `reblogs_count` (0.1.0), `replies_count` (2.5.0), `quotes_count` (4.5.0).
- `GET /api/v1/statuses/:id` is public for public posts; private posts need a user token with `read:statuses`, which sign-in already asks for.
- A batch read (`GET /api/v1/statuses?id[]=`) exists from 4.3.0, with no stated maximum. Own Your Post reads one post per call so older servers work too.
- Own Your Post saves likes = `favourites_count`, comments = `replies_count`, shares = `reblogs_count`. Quotes are left out of shares. A post that answers 404 gives no numbers.
- Tested against a fake only; no real Mastodon read yet.
