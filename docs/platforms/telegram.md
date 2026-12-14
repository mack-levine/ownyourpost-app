Checked: 2026-12-02 (Telegram Bot API, latest change on the page "Bot API 10.5", 2026-11-22)

## Connector status (2026-12-02)
Built: `packages/connectors/src/telegram`. Tested against a doc-shaped fake (no network). Not verified on a real channel.
Posts words, 1 to 10 photos (one photo alone, 2 to 10 as an album), or one video, to a channel.

## How a channel connects
The owner makes a bot with @BotFather, adds it to the channel as an administrator allowed to post, and pastes the bot's token into SentStamp. The channel is the handle: its public username, or for a private channel its number (`-100...`). Before saving, SentStamp checks with `getMe`, `getChat` and `getChatMember` that the chat is a channel and the bot may post there. The token is sealed like every other sign-in and never logged. No app review exists.

## Facts read
URLs read (2026-12-02):
1. https://core.telegram.org/bots/api
2. https://core.telegram.org/bots/faq
3. https://core.telegram.org/bots/features#botfather

- Requests [1 #making-requests]: `https://api.telegram.org/bot<token>/METHOD`, GET or POST, JSON or multipart (for uploads). Answer `{ok, result}` or `{ok:false, error_code, description, parameters{retry_after, migrate_to_chat_id}}`.
- `getMe` returns the bot (since 10.5 a BotFullInfo: `id`, `is_bot`, `username`). `getChat` takes `@username` or a number; `type` is private, group, supergroup or channel. `getChatMember`: an administrator has `status: "administrator"` and, for channels, `can_post_messages`.
- `sendMessage`: `text` "1-4096 characters after entities parsing"; `link_preview_options`.
- `sendPhoto`: "The photo must be at most 10 MB in size. The photo's width and height must not exceed 10000 in total. Width and height ratio must be at most 20." Caption "0-1024 characters after entities parsing".
- `sendVideo`: "Telegram clients support MPEG4 videos"; "Bots can currently send video files of up to 50 MB in size". Caption 0 to 1024.
- Sending files [#sending-files]: by URL "5 MB max size for photos and 20 MB max for other types of content"; by upload "10 MB max size for photos, 50 MB for other files". SentStamp always uploads, so the larger limits apply and Telegram never fetches SentStamp's storage.
- `sendMediaGroup`: "must include 2-10 items"; photos and videos may be mixed. Each item may carry a caption; SentStamp puts the words on the first.
- History: no method lists or searches a channel's past messages (updates come only as they arrive and are kept 24 hours). Telegram therefore cannot be searched for a post that may already be up.
- No idempotency key on any send method.
- Rate limits [2]: "avoid sending more than one message per second" in one chat; 20 per minute in a group; 429 with `retry_after`.
- `deleteMessage`: the 48-hour limit is from a summary of the page, not read word for word. unverified.
- A new token comes from @BotFather's `/token`; the docs give no revoke method for ordinary bots.

## Choices and differences
- Words are counted in UTF-16 code units: 4096 alone, 1024 with photos or a video. unverified: whether Telegram counts emoji as 1 or 2.
- The link to a post (`https://t.me/<channel>/<message id>`) is not in the Bot API docs. SentStamp shows it only for a public channel. unverified.
- A lost answer is handed to a person (`canFindExisting = false`).
- After a post, SentStamp cannot read it back (`canReadBackPost = false`); the proof is "Telegram accepted it".
- Numbers are not available to a bot for channel posts through the Bot API pages read; none are collected.

## Re-read 2026-12-14: delete a channel post (enabled, single posts)

Own Your Post deletes one published post on an owner's or admin's confirmed click (post page, "Take it down"). Never in bulk, never on its own. The record stays, marked as removed (migration 0057).

- Source: https://core.telegram.org/bots/api#deletemessage.
- Call: `deleteMessage` with `chat_id` and `message_id`; returns True. "A message can only be deleted if it was sent less than 48 hours ago"; a bot with can_post_messages can delete its outgoing messages in a channel. The confirm step says so.
- "message to delete not found" counts as already gone; any other refusal (too old, rights) is shown and the owner deletes it in Telegram, then presses Mark as removed.
- An album is recorded by its first message only, so deleting would leave the other photos up: albums are left to the owner.
