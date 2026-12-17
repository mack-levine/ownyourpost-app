# Tagging people (checked 2026-12-17)

A post tags someone as `@[Name]`, where Name is on the business's People list (migration 0071, page /w/<id>/people).
The engine (`input()`, thread parts, and the lost-answer search) and every page that shows or copies the words call
`resolveTags` (packages/connectors/src/tags.ts): the person's handle for the account's platform, or their plain name.
Nothing else in the words changes, so every platform still says the same thing.

| Platform | Written as | What it does | Source |
|---|---|---|---|
| X | @username | Linked, notifies | X behaviour; Buffer "Adding mentions (tags) in posts" |
| Instagram | @username | Caption mention, linked, up to 20 a post | capabilities/instagram.ts `mentions.max` 20; Buffer |
| Threads | @username | Linked once published | Threads API docs don't describe it (publishing reference has only `text`); Buffer reports it works |
| Bluesky | @handle.domain | Real mention: bluesky/facets.ts resolves the handle to a DID facet | docs.bsky.app "Links, mentions, and rich text" |
| TikTok | @username | "Hashtags (#) and mentions (@) are recognized when separated by spaces or line breaks" | TikTok Content Posting API, direct post `title` |
| Mastodon | @user@server | Mention, found by the server | Mastodon behaviour; Buffer |
| YouTube | @handle | Shown in the description; YouTube usually links handles. Not confirmed for API uploads | none checked |
| Telegram | @username | Public usernames show as links | Telegram behaviour |
| Reddit | u/name | Hand-posted | |
| Facebook Page, LinkedIn, Pinterest, Google Business, Substack, Discord, Slack | plain name | No text tagging Own Your Post can do | see below |

Not built (possible later):
- Instagram `user_tags` (tag on the photo/video itself; images need x,y; "Videos in carousels are not supported") and
  `collaborators` (up to 3 usernames; feed image, Reels, carousels). IG User Media reference.
- LinkedIn member mentions need `@[Name](urn:li:person:ID)` (little text format) and the person's URN, which only the
  restricted People Typeahead API gives; LinkedIn profiles can only tag their connections. Organization pages are possible.
- Facebook Page mentions of other Pages.
