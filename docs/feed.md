# Read-only schedule feed

Built 2026-11-12 for the owner's Grok agent, which needs to see what is scheduled and what is still a draft. Migration 0016, route `apps/web/src/app/api/feed/schedule/route.ts`.

## What a key can do

- Read the posts of the businesses listed on its row in `feed_keys`. Nothing else.
- For each post it sees the time, business, platform and account, whether SentStamp or the owner posts it, the state in owner words, the caption, the photo count, the live link once posted and the problem text when a post didn't go out.
- It never sees photo links, account secrets, members, approvals or the audit log. It cannot change, post, cancel or delete anything.
- Cancelled posts are left out. A post scheduled inside a platform's own app (Instagram, Meta Business Suite, TikTok Studio, YouTube Studio, Threads, Pinterest) is listed, with status `scheduled_in_app` and the app's name in `scheduled_in_app`; in the text format it reads "Scheduled in TikTok Studio | posted from TikTok Studio" (migration 0025).

## How to call it

```
GET http://localhost:3000/api/feed/schedule
Authorization: Bearer <key>
```

- A helper that can only open links may pass `?key=<key>` instead. The key then shows up in Vercel's request logs and in the helper's own history, so prefer the header when the helper supports it.
- `?days=` days ahead, 0 to 60, default 14. `?past=` days back, 0 to 14, default 2. Drafts with no time are always included.
- `?format=text` returns plain lines instead of JSON.
- A wrong, missing or revoked key gets 401.

## Making and revoking keys

Keys are made by hand. Generate 48 random characters on the owner's PC, store only the SHA-256 in the database, and put the key itself in a file on the owner's Desktop for him to paste into the helper. Never put a key in chat, a commit or a log.

```sql
insert into feed_keys (label, key_sha256, workspace_ids)
values ('Grok agent', '<sha256 hex>', array['<workspace id>', ...]::uuid[]);
-- Revoke, effective at once:
update feed_keys set revoked_at = now() where label = 'Grok agent';
```

`last_used_at` shows when a key last read the feed.

## Keys issued

| Label | Businesses | Issued | Key file |
|---|---|---|---|
