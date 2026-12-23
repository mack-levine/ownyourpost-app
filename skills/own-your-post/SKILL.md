---
name: own-your-post
description: Draft and schedule social media posts for a business through Own Your Post (ownyourpost.io), and check what went out. Use when someone asks to write, draft, plan, schedule, cancel or check posts for Instagram, Facebook, Threads, TikTok, Bluesky, Mastodon, Telegram, Discord, Slack, X, YouTube, Pinterest, LinkedIn or Google Business Profile and they use Own Your Post.
---

# Own Your Post

Own Your Post keeps one calendar of posts per business and publishes them once a person approves. You read the business's accounts and posts and save posts. You never publish: every post you save waits for a person in Own Your Post.

## Connect

The MCP server is `https://ownyourpost.io/mcp` (Streamable HTTP).

- With sign-in: add the server with no header. The app sends the person to Own Your Post, where they pick one business and either read only or read and write. In Claude Code: `claude mcp add --transport http own-your-post https://ownyourpost.io/mcp`, then sign in from `/mcp`.
- With a key: an owner or admin makes one in Own Your Post under Settings, API and webhooks. Where the business asks its owner to approve posts, only the owner can. Send `Authorization: Bearer sst_...`. In Claude Code: `claude mcp add --transport http own-your-post https://ownyourpost.io/mcp --header "Authorization: Bearer sst_..."`

One connection or key reaches one business. To work on another business, or to go from read only to read and write, the person revokes the connected app under Settings, API and webhooks and connects again, or makes a new key for that business. Connecting again without revoking keeps the old business and access. Never paste a key into a caption, a file or a chat message that others can read.

## Draft first

1. Call `list_accounts`. Note each account's `id`, `platform` and `postedBy`:
   - `sentstamp`: Own Your Post posts it after approval.
   - `by_hand`: the owner gets a reminder and posts it themselves, then marks it done.
   - `needsReconnect: true`: tell the person to reconnect that account in Own Your Post before you plan posts for it.
2. Call `list_posts` for the coming weeks so you do not repeat a post that is already planned. If the answer says `truncated: true`, ask for a shorter window before deciding a post is not there.
3. Write the caption. Use only facts the person gave you or that you can check. Give an account its own caption in `accounts[].caption` when a platform needs different wording (a shorter Bluesky post, hashtags only where they fit). On X, leave web addresses out, including a bare name like example.com: X charges far more for a post with a link. Give the X account its own caption, reworded so it still reads well. Only a long article may end with a link. If the answer has `warnings`, tell the person, or cancel the post and save it again without the link.
4. Call `create_post` with no `scheduledAt`. That saves a draft.
5. Tell the person the draft is saved, give them the post id, and say they open it in Own Your Post, check it and give it a time.

## Scheduling

Pass `scheduledAt` as a future ISO 8601 time with the business's zone, for example `2027-01-15T09:00:00-05:00`. The post then waits for a person to approve it, and goes out at that time only after approval. Ask the person for the time and zone if they have not said. A time that has passed is refused (`time_in_past`).

## Photos and videos

`create_post` takes media ids, not files. When the photo is at a public https address that opens the photo itself, call `add_photo_from_url` with that `url` and an `altText`; it returns `media.id`. It works over a sign-in connection or a key, as long as it can write. If it answers `photo_not_fetched`, the address redirects, is not public, or is not a JPEG or PNG under 4 MB: ask for a direct link or have the person add the photo in Own Your Post.

A photo that is a file on the person's computer goes through the REST API instead, using a read and write key for the same business:

```
POST https://ownyourpost.io/api/v1/media?alt=<describe the photo in plain words>
Authorization: Bearer sst_...
Content-Type: image/jpeg   (or image/png)
<the photo's bytes, up to 4,000,000>
```

The answer has `media.id`; pass it in `create_post`'s `media`. A media id from another business is refused (`unknown_photo`). Always write alt text that says what is in the photo. Do not upload a photo of a child unless the person says the family agreed; a business that asks for child consent refuses the post until someone confirms it in Own Your Post (`child_consent_needed`).

A photo or video that is a file on the person's computer can also go in over the MCP server, with a sign-in connection or a key, in three steps:

1. `start_upload` with `filename` (with its extension, like `reel.mp4`), `mime` (`video/mp4`, `video/quicktime`, `image/jpeg` or `image/png`), `bytes` (the file's exact size) and `accountId`. It returns `upload.url`, `upload.ticket` and `upload.mediaId`.
2. PUT the file's bytes to `upload.url` with its content type: `curl -sS -X PUT -H "content-type: video/mp4" --data-binary @reel.mp4 "<url>"`.
3. `finish_upload` with the `ticket` and an `altText`. For a video, also pass `width`, `height` and `durationMs`; read them with `ffprobe -v error -select_streams v:0 -show_entries stream=width,height:format=duration -of json reel.mp4` (duration is in seconds there; multiply by 1,000). It returns `media.id` for `create_post`.

A video at a public https address that opens the file itself can be copied with `add_video_from_url` (`url`, `accountId`, `altText`, and `width`, `height`, `durationMs` when known). If it answers `video_not_fetched`, use the three-step upload instead.

Limits: videos are MP4 or MOV up to 50 MB; photos are JPEG or PNG up to 4,000,000 bytes. A ticket lasts one hour; after `upload_expired`, call `start_upload` again. A post takes one video on its own, or up to 10 photos.

## When a call is refused

A tool call refused for a bad field, a rule or a read-only connection comes back as a tool result with `isError: true`, carrying `{"error": {"code": "...", "message": "..."}}`. Read the message and fix the request:

- `invalid_post`: the `problems` list says what is wrong. Some problems belong to one account (caption too long, too many photos, a photo the platform will not take): shorten that account's caption or leave it out. Some belong to the whole post (a video mixed with photos): fix the post itself. Then try again.
- `read_only`: this connection cannot write. Ask the person to revoke and connect again with read and write, or to make a read and write key.
- `unknown_account`: call `list_accounts` again and use those ids.
- `platform_blocked`: the business never posts to that platform. Leave it out.
- TikTok: a TikTok account with `postedBy: sentstamp` needs a person to pick TikTok's settings and agree to its terms, so that post is made in Own Your Post. Leave those accounts out of `create_post` (including one is refused with `invalid_post` or `tiktok_needs_person`), save the post for the others, and tell the person.
- `empty_caption`, `time_in_past`, `bad_time`: fix the field and try again.

Some failures are HTTP errors, not tool results:

- 401: the key or sign-in is missing, wrong, revoked or expired. Ask the person to sign in again or make a new key.
- 429: wait the `Retry-After` seconds. Limits are 120 calls a minute, 30 of them changes.
- 5xx: the post may have been saved anyway. Call `list_posts` before sending `create_post` again, so you do not save it twice. Tell the person if it keeps failing.

## What you cannot do

No connection can approve, publish, delete a post, disconnect an account, agree to TikTok's terms, confirm child consent or change billing. Do not tell the person a post is live until `get_post` shows it published.

`cancel_post` takes back what is still waiting on a post. It is refused while any part is going out or its result is not known yet, and, where the business asks its owner to approve posts, while a part is approved or scheduled; then the person changes it in Own Your Post. A post that is already live comes down only on the platform itself, by the person.

## Checking results

`get_post` shows each account's status, any `problem`, and the live `link` where there is one. Telegram posts and Slack photo posts are marked sent without being read back, and a post the owner marked done by hand may have no link. `list_posts` shows a window of posts. Report what you see; if a post failed, quote its problem and point the person to Own Your Post to fix it.

Full reference: https://github.com/mack-levine/ownyourpost-app/blob/main/docs/api.md
