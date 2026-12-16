# Instagram native replies (Own Your Replies, native mode)

Status, 2026-12-16: built and tested against a fake Meta and recorded answers. Off. The
worker route sends nothing unless REPLIES_NATIVE=on and REPLIES_NATIVE_TRANSPORT=meta, and only for offers an owner approved word for word. No Meta app
setting, permission, webhook subscription or review has been requested or changed.

## What it does

When someone comments exactly the approved keyword on a post with a native offer, Own Your Post sends that commenter
one private reply with the approved words and the offer link. Nothing else: no follow-ups, no other messages.

## Safety rules (enforced in `supabase/migrations/0064_replies.sql` and `packages/replies`)

- A person with approval rights approves the exact reply. The approval is a hash of destination, account, keyword,
  words with the real link, expiry, cap and revision; it is checked again right before every send. Any change needs a
  new approval and drops queued replies.
- Keyword: the whole comment, after Unicode NFKC and trimming punctuation/emoji at the ends, must be the one word
  (case-insensitive, 2 to 30 ASCII letters or digits). "menu!" matches MENU; "no menu please" does not.
- Not answered: the account's own comments, replies to comments, ads, comments made before approval or after expiry,
  comments older than 7 days minus a 30-minute margin, a second comment by the same person on the same post, a comment
  already answered through any revision or copy of the post.
- Comments arriving while a post is still publishing are held (quarantined) up to 30 minutes until the post id is
  known, never guessed.
- Each comment id gets at most one reply, ever (unique index). Workers lease a reply for 120 s; a lease that runs out
  becomes "unknown" and is never re-sent automatically, because Meta may have delivered it.
- Throttle answers (codes 4, 17, 32, 613) wait for Meta's `estimated_time_to_regain_access`, at least 60 s; three
  failed attempts reject. Budget: 200 replies per account per rolling hour, and the offer's own cap.
- Global stop: `engine_config` key `replies.native_off` = `on` stops all claiming at once.
- Stored per comment: account id, comment id, media id, the one candidate word, a keyed hash of the commenter id.
  No comment text, no usernames. 30 days; replies 90 days.

## Meta documentation checked (2026-12-16)

Read on developers.facebook.com on 2026-12-16. Treat as needing a re-check before review.

- Private replies: `POST /<IG_ID>/messages` with `{"recipient":{"comment_id":…},"message":{"text":…}}` and a bearer
  token (graph.facebook.com for Facebook Login, graph.instagram.com for Instagram Login). Page states one message per
  commenter, within 7 days of the comment. Last updated Jun 30 2026 per the page.
- Permissions listed for it (re-read 2026-12-16): Instagram Login `instagram_business_basic` +
  `instagram_business_manage_comments`; Facebook Login `instagram_basic`, `instagram_manage_comments`,
  `pages_read_engagement` (plus `ads_management`, `ads_read` for a Business Manager role on the Page). No messaging
  permission is listed. Webhooks `comments` and `live_comments` are listed as required.
- Rate limiting: 750 calls per hour per Instagram professional account for posts and Reels; throttle codes 4, 17, 32,
  613; `X-Business-Use-Case-Usage` carries `estimated_time_to_regain_access` in minutes.
- Webhook `comments` field value: `from {id, username, self_ig_scoped_id}`, `id`, `media {id, media_product_type,
  ad_id, ad_title, original_media_id}`, `parent_id`, `text`. No timestamp, so the worker looks up the comment's time
  before matching.
- The webhooks setup page did not load during this build. The `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with
  the app secret) check follows Meta's long-standing scheme but was not re-verified on 2026-12-16.

Open questions to settle before review:

1. Is the comment's `timestamp` field the right source for comment time, and does it need extra permission?
2. "One message per commenter": per comment, or per person per post? The code allows one per comment and one per
   person per post, the stricter reading.
3. Does each professional account need `subscribed_apps` for the `comments` field, and does that need a Page token?
4. Settled 2026-12-16: the private replies page says the reply goes to the Requests folder if the person does not
   follow the account, otherwise to their inbox.
5. Does a business that only connects its own accounts need App Review at all? Meta's Instagram App Review page says
   apps serving only a business the developer owns or manages don't, but the Instagram Messaging "your own business"
   page talks about completing App Review. Settle this before planning a pilot.

## What's left before any real message

1. Done 2026-12-16: the worker looks up the saved sign-in for the exact Instagram account (`lib/replies/native-tokens.ts`);
   a missing sign-in is recorded as refused with no call made. Needs review before any real run.
2. Native screens: approval screen showing the exact reply with the real link, keyword, expiry, cap; per-post pause.
   (The database functions exist; the composer only shows native as unavailable.)
3. Meta app: add the comments webhook, permissions above, app review with a screencast, business verification.
4. Schedule `POST /api/replies/worker` every minute and `replies_prune()` daily.
5. A test-account run (below), then a pilot with one business, with Mack's go-ahead.

## Meta review checklist

- [ ] App in Live mode is not touched until review passes; all testing with app roles only.
- [ ] Permissions requested: `instagram_manage_comments` (+ messaging permission if required), with use-case text.
- [ ] Screencast: owner connects account, creates offer, approves exact reply, test user comments keyword, reply arrives, owner pauses.
- [ ] Privacy policy covers comment ids, hashed commenter ids, retention (30/90 days), deletion.
- [x] The data deletion callback (`/api/connect/instagram/removed`) deletes that account's comment and reply records and pauses its automatic replies (`replies_forget_account`).
- [ ] Webhook verify token and signature check confirmed against Meta's test button.

## Test-account walkthrough (for later; not done)

1. In the Meta app (development mode), add a tester Instagram professional account and a second tester personal account.
2. Set `REPLIES_NATIVE=on`, `REPLIES_NATIVE_TRANSPORT=meta`, webhook token, actor key, worker key on a staging copy only.
3. Subscribe the staging webhook URL to `comments`; press Meta's test button; expect 200 and one stored event.
4. Make a native offer on a test post, approve it, comment the keyword from the second account.
5. Run the worker once; check one `accepted` dispatch with a Meta message id and the reply in the tester's inbox or Requests.
6. Comment again from the same account; expect "already replied". Pause; comment from a third tester; expect no reply.
