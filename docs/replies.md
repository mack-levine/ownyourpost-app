# Own Your Replies

A post's Instagram destination can carry one offer: a short page, hosted by the business's own Own Your Email, with
what the post promised ("Comment MENU for this week's menu") and an optional email sign-up that people confirm by
email. The post's page then shows how many people confirmed through that offer.

Two ways to get the link to people, never both on one destination:

- Link mode (built, default when switched on): the owner pastes the link into the DM tool they already use. Own Your
  Post reads no comments and sends no messages.
- Native mode (built behind its own switch, off): Own Your Post sends one approved private reply to a comment that is
  exactly the keyword. See [platforms/instagram-replies.md](platforms/instagram-replies.md). It can't send anything in
  this build.

Own Your Email holds every address, consent record and subscriber. Own Your Post keeps only the link, the offer words
and four totals.

## Switches and settings

| Name | Default | What it does |
| --- | --- | --- |
| `REPLIES_ENABLED` | off | `on` shows Own Your Replies: Settings page, composer panel, post card, calendar mark |
| `REPLIES_WORKSPACES` | none | Comma-separated workspace ids that get Replies. In a production build an empty list keeps Replies off for every business |
| `REPLIES_EMAIL_ORIGINS` | none | Comma-separated Own Your Email origins this app may call, `https://` only. `http://localhost…` only counts under `next dev` |
| `TOKEN_KEY` (or `UPLOAD_SIGNING_SECRET`) | existing | Seals each connection's secret (AES-256-GCM, bound to its key id), as for account tokens |
| `REPLIES_NATIVE` | off | `on` opens the Instagram webhook and worker routes. Native stays unusable without the next one |
| `REPLIES_NATIVE_TRANSPORT` | unset | `meta` selects the Meta adapter. Without it the worker refuses to run |
| `REPLIES_WEBHOOK_VERIFY_TOKEN` | unset | Meta's webhook verify token (24+ characters) |
| `REPLIES_ACTOR_KEY` | unset | Key for hashing commenter ids (32+ characters). Comment text is never stored |
| `REPLIES_WORKER_KEY` | unset | Bearer key for `POST /api/replies/worker` (32+ characters) |

The Instagram app secret for webhook signatures comes from the existing platform app record (`engine_platform_app`).

## Screens

- Settings, Own Your Replies (`/w/<id>/settings/replies`): paste the Own Your Email address and one-time code, see the
  brand and list names, confirm. End the connection (pauses every offer on it).
- Composer: a Replies card appears when an Instagram account is picked. Collapsed until "Add an offer" is ticked.
  Link mode only; native shows why it can't be picked. Offer title, page text, optional https link, optional sign-up
  with the owner's own consent words, comment word, "Add this line to the caption" (only when pressed), "Try a
  comment" (shows whether a comment would match and why), page preview. Warns when the caption asks people to
  "comment X" but nothing will answer. A repeating post can't carry an offer yet.
- Post page, Replies card: status, the link with Copy link / Copy suggested reply / Preview, New confirmed, Already
  subscribed, Waiting to confirm, New still subscribed, as-of time and last check, Refresh, Pause sign-ups / Resume,
  End offer, Change the offer (warns it makes a new link), recent offers in the business for comparison.
- Calendar: a small link mark on posts with an offer that hasn't ended; an "Offer" chip in the list view.

## How it works

1. Connect: the app trades the code for a key at Own Your Email (`pair`), seals the secret, stores a `pending`
   connection, shows the names, and confirms on both sides only when the person presses "Yes, connect".
2. Save an offer: `replies_campaign_save` (checks role, the destination is Instagram in this business, connected).
   Any change bumps the revision.
3. Provision: `POST /campaigns` with idempotency key `<campaign id>:r<revision>`, so a retry after a lost answer gets
   the same link. Then `replies_campaign_provisioned`. A new revision gets a new link and the old one is paused at Own
   Your Email (its page stays up with sign-up closed).
4. Totals: read when the post page opens (at most once a minute per offer) or on Refresh. On failure the last totals
   stay, with the reason and their age (and a warning after six hours).
5. Pause / end: stops here first, then tells Own Your Email. If Own Your Email can't be told, the card says so and the
   button can be pressed again. Resume asks Own Your Email first.

All calls to Own Your Email: trusted origins only, redirects refused, 10 s timeout, reads retried twice (0.4 s, 1.5 s
plus jitter). Nothing logs a URL, a body or a secret. Contract: [contracts/replies-v1.json](contracts/replies-v1.json).

## Data map

| Where | What | Who can read it | Kept |
| --- | --- | --- | --- |
| `email_connections` | Own Your Email origin, key id, brand and list names, status | members of the business | until deleted |
| `email_connection_secrets` | sealed secret | service role only | deleted when the connection ends |
| `reply_campaigns` | offer words, link, ref, status, revision, last totals; native: keyword, reply, expiry, cap, approval | members | with the post |
| `reply_comment_events` | native only: account id, comment id, media id, the one candidate word, keyed hash of the commenter, times | service role only | 30 days (`replies_prune`) |
| `reply_dispatches` | native only: one row per reply to send, outcome, Meta message id | service role only | 90 days (`replies_prune`) |
| Own Your Email | addresses, consent words and time, list membership, suppressions | the brand's owner there | see its `docs/REPLIES.md` |

Every change is written to `audit_log` (`replies.*`). Migration: `supabase/migrations/0064_replies.sql`.
`replies_prune()` needs a daily schedule once native mode is used; link mode stores nothing that needs pruning.

## Monitoring

- Post page: each offer shows its last successful read and any read error.
- `replies_health(actor, workspace)`: native queue length, oldest queued, last webhook, sends in the last hour, skip and
  failure reasons. No comment, person or message content.
- Own Your Email's Own Your Replies page shows the same totals from its side.

## Cost drivers

Link mode: one signed call per offer save, one per post page view per minute per offer, one per pause/resume. No
third-party services. Native mode adds Meta Graph calls (one per reply, plus a comment-time lookup when the webhook
has none) and webhook traffic; Meta's documented limit is 750 calls per hour per Instagram professional account for
posts and Reels, and the worker's own default budget is 200 replies per account per rolling hour.

## Turning it off

1. Unset `REPLIES_ENABLED` (and `REPLIES_NATIVE`). Every Replies screen, mark and route disappears; nothing else
   changes. Offer pages at Own Your Email keep working until their connection is ended there.
2. To stop every offer page too: end each connection (Settings, Own Your Replies, End connection), or end them in
   Own Your Email.
3. To remove the code: revert the Replies commit. The migration's tables and functions can stay unused. To drop them:
   `drop function` each `replies_*` function, then `drop table reply_dispatches, reply_comment_events, reply_campaigns,
   email_connection_secrets, email_connections;`. No other table references them.

## Try it on your computer

Both apps run locally with made-up data; nothing is sent anywhere.

```
# Own Your Email repo
node tools/replies-practice.js --reset          # http://localhost:4455

# Own Your Post repo
npm run practice:reset -w @sentstamp/web        # fresh Replies practice data
npm run practice -w @sentstamp/web              # http://localhost:3111 (REPLIES_ENABLED=on, origins = localhost:4455)
```

Practice mode keeps Replies data in a local PGlite database (`apps/web/.practice/replies`, git-ignored) running the
real migrations, so the Replies screens run the same database functions as production. The rest of practice mode is
fixed made-up data: saving a new post opens Jack's Cookies' existing scheduled menu post instead of a new one.

The browser walkthrough (acceptance test 9) is `apps/web/scripts/replies-demo.mjs`; the two apps together are tested
by `packages/replies/src/cross-app.test.ts` with `REPLIES_EMAIL_REPO` set.

## Self-hosting

1. Run Own Your Email with a public https address.
2. In Own Your Post set `REPLIES_ENABLED=on`, `REPLIES_WORKSPACES=<your workspace ids>` and `REPLIES_EMAIL_ORIGINS=https://your-email-address`, apply migration
   0064, redeploy.
3. Connect each business from Settings, Own Your Replies.
