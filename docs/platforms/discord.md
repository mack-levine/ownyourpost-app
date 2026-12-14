Checked: 2026-12-02 (discord.com/developers URLs redirect to docs.discord.com, same company)

## Connector status (2026-12-02)
Built: `packages/connectors/src/discord`. Tested against a doc-shaped fake (no network). Not verified on a real server.
Posts words, 1 to 10 photos, or one video, to one channel, through that channel's incoming webhook.

## How a channel connects
Someone with Manage Webhooks on the Discord server makes a webhook for the channel (channel settings, Integrations, Webhooks) and pastes its address into SentStamp. SentStamp checks it with Get Webhook with Token before saving. The address is a secret (its token is in the path), so it is sealed like every other sign-in and never logged or shown again. No bot and no app review.
The owner-facing steps come from Discord's support article, which refused automated reading (403). unverified.

## Facts read
URLs read (2026-12-02):
1. https://docs.discord.com/developers/resources/webhook
2. https://docs.discord.com/developers/reference
3. https://docs.discord.com/developers/topics/rate-limits
4. https://docs.discord.com/developers/resources/message (the second half read only as a summary)
5. https://docs.discord.com/developers/topics/opcodes-and-status-codes
6. https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks (HTTP 403, not read)

- Execute Webhook [1]: `POST /webhooks/{id}/{token}`; `?wait=true` "returns the created message body" (otherwise 204). `content` "up to 2000 characters"; `embeds` up to 10; `flags` may be SUPPRESS_EMBEDS, SUPPRESS_NOTIFICATIONS, IS_COMPONENTS_V2. Files as multipart `files[n]` with `payload_json`.
- Upload size [2]: "The default limit is 20 MiB for all users", per file, higher only by Nitro or server boosts. Maximum attachments: 10 (error 30015). Request size 25 MiB comes from the summary of [4]. unverified.
- Get Webhook with Token [1]: no other sign-in; answers `id`, `type` (1 Incoming), `guild_id`, `channel_id`, `name`.
- Get, Edit and Delete Webhook Message [1]: `/webhooks/{id}/{token}/messages/{message.id}`. There is no list or search: only a message whose id was kept can be read.
- Message [4]: `id`, `channel_id`, `timestamp`, `webhook_id`. A link of the form `https://discord.com/channels/{guild}/{channel}/{message}` is not in the pages read. unverified.
- Rate limits [3]: headers `X-RateLimit-*`; 429 body `{retry_after, global}` and `Retry-After`. "If a webhook returns a 404 status you should not attempt to use it again." Invalid requests (401, 403, 429): 10,000 per 10 minutes.
- No `nonce` or `enforce_nonce` on Execute Webhook [1]: no protection against a double post.
- Errors [5]: `{code, message, errors}`. 10015 Unknown webhook, 50027 Invalid webhook token, 40005 and 50045 too large, 50035 invalid form body, 50006 empty message.

## Choices and differences
- Words are counted in UTF-16 code units up to 2000 (Discord's counting unit is not stated; UTF-16 is never shorter than characters). unverified.
- Photos: JPEG, PNG, GIF, WebP up to 20 MiB each and, until checked, 25 MiB in all. Video: MP4, MOV or WebM up to 20 MiB.
- A webhook that answers 404, 401 or Discord code 10015 or 50027 is treated as gone: the account asks to be connected again.
- A lost answer is handed to a person (`canFindExisting = false`).
- Read back works for posts SentStamp made: Get Webhook Message by its id.
- Numbers (reactions) are not available to a webhook; none are collected.

## Re-read 2026-12-14: delete a webhook message (enabled)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://docs.discord.com/developers/resources/webhook (Delete Webhook Message).
- Call: `DELETE /webhooks/{webhook.id}/{webhook.token}/messages/{message.id}`; no Authorization header (the token is in the address, never logged); 204 No Content. Optional `thread_id` query is not needed: Own Your Post posts to the channel itself.
- Discord code 10008 (Unknown Message) counts as already gone.
