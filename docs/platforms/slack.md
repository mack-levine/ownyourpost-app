Checked: 2026-12-02 (docs.slack.dev)

## Connector status (2026-12-02)
Built: `packages/connectors/src/slack`. Tested against a doc-shaped fake (no network). Not verified on a real workspace.
Posts words, 1 to 10 photos, or one video, to one channel, as a Slack app the owner makes in their own workspace.

## Why an app and not an incoming webhook
An incoming webhook takes words and Block Kit only. It cannot upload a file, and an image block needs a public address that stays up; SentStamp's media addresses are signed for an hour. Photos and video therefore need the Web API with `files:write`, so SentStamp uses a bot token for everything.

## How a channel connects
The owner makes a Slack app for their workspace (api.slack.com/apps, From scratch), adds the bot scopes `chat:write` and `files:write`, installs it to the workspace, invites the app to the channel (`/invite @AppName`), and pastes two things into SentStamp: the Bot User OAuth Token (`xoxb-...`) and the channel's ID (channel details, at the bottom, `C...`). SentStamp checks the token with `auth.test` before saving. The token is sealed and never logged. An app used only in its own workspace needs no Slack review: "Undistributed apps exist on a single workspace and can use the full range of app capabilities"; review applies to Marketplace listing.

## Facts read
URLs read (2026-12-02):
1. https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks
2. https://docs.slack.dev/reference/methods/chat.postMessage
3. https://docs.slack.dev/messaging/working-with-files
4. https://docs.slack.dev/reference/methods/files.getUploadURLExternal
5. https://docs.slack.dev/reference/methods/files.completeUploadExternal
6. https://docs.slack.dev/reference/block-kit/blocks/image-block
7. https://docs.slack.dev/apis/web-api/rate-limits
8. https://docs.slack.dev/reference/methods/chat.getPermalink
9. https://docs.slack.dev/reference/methods/conversations.history
10. https://docs.slack.dev/reference/methods/auth.test
11. https://docs.slack.dev/authentication/installing-with-oauth
12. https://docs.slack.dev/reference/methods/files.upload, oauth.v2.access, auth.revoke, https://docs.slack.dev/app-management/distribution

- Incoming webhook [1]: answers plain `ok`, no message `ts`; cannot delete; no file upload documented.
- `chat.postMessage` [2]: scope `chat:write`; `channel`, `text` ("For best results, limit the text field to 4,000 characters"; over 40,000 is truncated), `unfurl_links`. Answer `{ok, channel, ts, message}`. Errors read today include `not_in_channel`, `channel_not_found`, `is_archived`, `invalid_blocks`, `msg_blocks_too_long`, `rate_limited`, `posting_to_channel_denied`. The common auth errors the connector also handles (`invalid_auth`, `not_authed`, `token_revoked`, `account_inactive`, `missing_scope`) were not re-read today. unverified.
- Uploads [3][4][5]: `files.getUploadURLExternal` (`filename`, `length`, optional `alt_txt` up to 1000) gives `upload_url`, `file_id`; POST the bytes to `upload_url` (200 on success); `files.completeUploadExternal` (`files=[{id,title}]`, `channel_id`, `initial_comment`) "can only be called once" and shares the files in one message. Its answer lists the files; no message `ts` is documented. `files.upload` was sunset on 2025-11-12.
- Maximum file size for this flow: not stated. SentStamp's own 50 MB upload limit applies.
- `chat.getPermalink` [8]: `channel`, `message_ts`; no scope.
- `conversations.history` [9]: needs `channels:history`; a time filter, not a search. SentStamp does not ask for it.
- Rate limits [7]: "no more than one message per second per channel"; 429 with `Retry-After`. Upload methods are Tier 4.
- `auth.test` [10]: `{ok, url, team, user, team_id, user_id, bot_id}`.
- Bot tokens do not expire unless token rotation is switched on [11].

## Choices and differences
- Words are counted in UTF-16 code units up to 4,000, Slack's own advice, not its 40,000 truncation point.
- Photos: PNG, JPEG, GIF (the formats the image block lists; uploaded files are shown inline in Slack, which is unverified for WebP). One video: MP4 or MOV.
- Posts with files have no message `ts` in the answer, so they are recorded by their first file's id and shown without a link. Words-only posts get their link from `chat.getPermalink`.
- A lost answer is handed to a person (`canFindExisting = false`). Slack has no idempotency key.
- Numbers are not collected.

## Re-read 2026-12-14: delete a message (enabled, words-only posts)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://docs.slack.dev/reference/methods/chat.delete.
- Call: `chat.delete` with `channel` and `ts`, scope `chat:write` (already asked for). With a bot token it deletes only the bot's own messages. Rate limit Tier 3. `message_not_found` counts as already gone.
- A post with files is recorded by its first file's id, not a message ts, so it is left to the owner in Slack (then Mark as removed).
