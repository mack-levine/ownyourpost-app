# Connectors and the publishing engine

Draft 0.2, 2026-10-30. The TypeScript contract is [packages/connectors/src/types.ts](../../packages/connectors/src/types.ts); the engine is [packages/engine](../../packages/engine). Status: tested (unit, SQL and chaos tests against the fake platform; no real platform, Supabase project or Trigger.dev account yet).

## Contract additions beyond the brief

| Method | Why |
|---|---|
| `readQuota` | Pre-flight and the limiter use the quota the API reports (Instagram `content_publishing_limit`, Threads equivalent) instead of hardcoded numbers. Platforms with no quota endpoint return our own count. |
| `findExisting` | Before any retry after a possible publish, look for the post by caption hash and time window. Guards against double posts. |
| `readBack` | Proof of delivery. Returns null where the platform gives no read scope; the target is then marked `accepted_only`. |
| `classifyError` | Each connector owns the mapping from its raw errors to our error catalog, with an owner sentence and one action. |
| `PlatformError.mayHavePublished` | Timeouts and some 5xx responses send the target to `outcome_unknown`, never straight to retry. |
| `ErrorClass` `policy_hold` and `forced_disclosure` | TikTok spam holds that clear on their own, and platforms that force a disclosure label, each need a different response from a normal failure. |
| `MediaSpec.kind` `document` | LinkedIn document posts (PDF, PPT, DOC) are media with no aspect ratio. |
| `MediaSpec.minHeight` / `maxHeight` | X video has separate width and height bounds (32 to 1920 px each side; X's page says 1280x1024, see docs/platforms/x.md); TikTok 360 to 4096 px both sides. |
| `caption.maxBytes` | Bluesky caps a post at 300 graphemes and 3,000 UTF-8 bytes; both are checked. |
| `QuotaRule.window` `per_15_min`, `per_hour` | X posts are limited per 15 minutes, Bluesky write points per hour. |
| `requiredChoices` | Override keys the owner must set on every post, such as TikTok's `privacyLevel` (no default allowed). |
| `PlatformError.affectsAccount` | Token expired, permission missing, account restricted: the whole account is held, not just one post (added in M3). |
| Catalog code `<platform>.quota_exceeded` | A retryable error meaning the account's posting window is used up. The engine moves the post past the reset instead of backing off (added in M3). |

Title comes from `overrides.title`; per-post consent from `overrides.consentGiven === true` wherever `requiresHumanConsentPerPost` is set.

## Target state machine

One module owns every transition. Anything else that wants to change a target's status calls it, and it writes `state_transitions` and `audit_log` in the same transaction.

```
draft ──► pending_approval ──► approved ──► scheduled ◄──► at_risk
  │              │                              │
  │              └──► draft (edit bumps version)│
  ▼                                             ▼
cancelled ◄────────────────────────────── publishing
                                               │
              ┌────────────────┬───────────────┼──────────────────┐
              ▼                ▼               ▼                  ▼
     platform_processing  outcome_unknown   failed ◄────────► scheduled (retry)
              │                │               ▲
              ▼                ▼               │
          published ◄──── (found) / (not found → scheduled, next generation)
```

| From | To | Trigger |
|---|---|---|
| draft | pending_approval | Submitted; workspace or policy requires approval |
| draft | scheduled | Submitted by a role allowed to schedule without approval; pre-flight passes |
| pending_approval | approved | Approval of the current `content_version` |
| pending_approval, approved, scheduled | draft | Content edited (approval invalidated) |
| approved | scheduled | Pre-flight passes |
| scheduled | at_risk | Pre-flight fails with something not auto-fixable |
| at_risk | scheduled | Fixed (reconnected, re-rendered, moved slot) |
| at_risk | draft | Owner edits the post to fix a pre-flight problem (added in M3) |
| scheduled | publishing | Job starts within 60 s of `scheduled_at` |
| scheduled | awaiting_owner | Assisted account: the job starts and reminds the owner instead of calling the platform (added 2026-10-31) |
| awaiting_owner | published | The owner pressed Mark as posted; `confirmation` is `owner_marked` |
| awaiting_owner | scheduled, draft, cancelled | The owner moved, edited or dropped it |
| publishing | published | Publish ok and `readBack` confirms, or `accepted_only` |
| publishing | platform_processing | Async platform accepted; polling `getStatus` |
| platform_processing | published / failed | Status result |
| platform_processing | outcome_unknown | The platform no longer knows the post id; look for it (added in M3) |
| platform_processing | scheduled | The platform failed the post while processing it; retry with generation + 1 (added in M3) |
| publishing | outcome_unknown | Error with `mayHavePublished` |
| outcome_unknown | published | `findExisting` or `getStatus` found it |
| outcome_unknown | platform_processing | Found it, but it isn't readable yet (added in M3) |
| outcome_unknown | scheduled | Not found after the check window; attempt generation + 1 |
| outcome_unknown | failed | The platform cannot be searched (`canFindExisting: false`, TikTok), so a person checks instead of a second send (added 2026-11-29) |
| publishing | scheduled | Retryable error inside the retry window |
| publishing | failed | User-fixable, permanent, forced disclosure, or retry window used up |
| failed | scheduled | Human pressed Retry, or agent recovery at level 3 for system-fixable errors |
| failed | cancelled | Owner gives up on that platform for this post, such as after a forced disclosure (added in M3) |
| any pre-publish | cancelled | Human or permitted agent action |

A post's status is derived: all targets published → published; some published and some failed → partially_published; any publishing/processing/unknown → publishing; and so on. Unit tests cover every allowed and every forbidden transition. `outcome_unknown` can never go straight to `failed`: we always look for the post first.

The same table lives in SQL (`engine_transitions()`, migration 0003), so the database refuses an illegal change even if code is wrong. One test keeps the two tables identical; another does the same for the derived post status.

## Scheduling and the sweeper

- Each scheduled target becomes a Trigger.dev delayed job keyed by target id, attempt generation and an enqueue sequence number. The sequence makes every key new, so Trigger.dev's idempotency cache can never hand back a finished run in place of a needed one.
- A sweeper runs every minute. For targets due in the next 2 minutes it checks that the recorded job is still live and queues a new one if not, so a dropped job is replaced before the slot. A target still waiting 20 seconds past its slot gets a fresh job whatever the queue says, which covers a job the queue reports as live but never runs. A lost job can never mean a lost post.
- Claiming a target is a compare-and-set on the database row: `scheduled` to `publishing`, only for the current generation and only once it is due by the database clock. Duplicate or early deliveries do nothing. A job that fires early because the queue's clock runs ahead re-arms itself, pushed later by the amount it was early.
- A claim carries a 5-minute lease. If a worker dies mid-publish, the lease expires, and the sweeper moves the target to `outcome_unknown` and looks for the post. Each connector must time out its own requests well inside the lease (2 minutes), or a slow but live worker could post after the search gave up.
- The sweeper also releases posts held for an account that is healthy again, re-raises any alert a crash skipped, and re-sends any alert that was never delivered.
- Pre-flight jobs run at schedule time and at T-30 minutes.
- Our engine is the source of truth even where a platform supports native scheduling. Native scheduling is not used in v1, because a natively scheduled post we later cancel or edit creates a second source of truth.

## Idempotency

Key = `sha256(target_id + ':' + attempt_generation)`. Sent where the platform accepts one; always logged in `publish_attempts`. The generation only increments after we have proven the previous attempt did not publish (`findExisting` returned nothing after the check window). The check window per platform is set from its processing time (Instagram container processing, YouTube upload processing), defaulting to 10 minutes.

## Retries

| Class | Behavior |
|---|---|
| retryable | Exponential backoff with full jitter, base 30 s, cap 10 min, honor Retry-After. Stop 2 hours after the first attempt, or 30 minutes after the slot for time-sensitive posts. Then failed. A `quota_exceeded` code is not retried this way: the post moves past the reset and the owner is told. |
| system_fixable | Re-render media with the platform spec, retry once. Second failure → failed with owner message. |
| user_fixable | Failed immediately, alert, red banner. If the error affects the account, the account is marked `needs_reauth` and its other targets due in the next 24 h go to at_risk, all under one account alert that counts the waiting posts. Posts due later are held when their time comes. Reconnecting releases the held posts; posts that already failed keep waiting for Retry, each with its own alert. |
| policy_hold | Wait. Poll status on the platform's stated schedule (TikTok 24 to 48 h). Owner sees amber with the expected clear time. |
| forced_disclosure | Blocked before publish. Owner decides. |
| permanent | Failed, alert. |

## Rate limits and quota

Token bucket per platform app and per account, refilled from `quota_state`. When a scheduled target would exceed a quota, pre-flight moves the lowest-priority post to the next open slot that has quota and tells the owner, instead of failing at publish time. Priority: owner-scheduled over agent-scheduled, time-sensitive (offer, event) over evergreen.

The YouTube per-project upload bucket (100 a day) is shared across all customers. Until the quota audit passes, it is allocated per org fairly and shown on the Settings page as "YouTube uploads left today".

## Alerts

- There is one open alert per account problem ("Instagram disconnected Pine Hill Pottery's account @pinehillpottery. 2 posts are waiting."), refreshed as the count changes, and one per failed post. Each names the business, the account and the one fix.
- Red alerts go to push and email, and show in a red banner on the business's pages until resolved. Information alerts (a post moved to stay inside a quota) show in the app only.
- Email and push are not connected yet: email needs a mail provider account, push needs the phone app (M5). Until then the alert stays marked "not sent" and the sweeper retries every minute, so nothing is lost when a provider is added.

## Error catalog

`packages/connectors/<platform>/errors.ts` maps platform codes to `{ class, code, ownerMessage, ownerAction, mayHavePublished }`. Every message names the business, the account and the fix. Unknown codes get a generic message plus a ticket to add them, and count against the "zero unexplained failures" metric. Examples from the platform research:

| Code | Owner message | Action |
|---|---|---|
| instagram.token_expired | Instagram disconnected Pine Hill's account. 2 posts are waiting. | Reconnect, then press Retry. |
| instagram.server_error_maybe_posted | Instagram had a server error. We're checking whether the post went up before trying again. | None; we'll update in 10 minutes. |
| youtube.quota_exceeded | YouTube's daily upload limit for the app is used up. | We moved this to tomorrow 9:00. Keep or pick another time. |
| tiktok.spam_risk | TikTok is reviewing this video as possible spam. These usually clear in 24 to 48 hours. | Nothing to do yet. |
| x.forbidden | X refused the post (403). | Check the account isn't restricted on X, then Retry. |

## Media pipeline

On upload: ffprobe, checksum, store original in R2, then render per-platform specs in background jobs (H.264/AAC MP4, faststart, blur-pad or smart crop as the owner chooses, bitrate and size inside spec). Cover frame candidates at 3 points. Large files go direct to R2 by resumable multipart upload. Intake flags quality issues and apparent minors (see agent-policy.md).

## Time

UTC plus IANA zone stored on every scheduled post. Tests cover the spring-forward gap (a 2:30 slot on the March change day runs at 3:30 local, with a note) and the fall-back overlap (1:30 runs once, at the first occurrence). The calendar shows the workspace zone with the viewer's zone on hover.

## Assisted accounts

Added 2026-10-31 so a platform can be used before, or without, paid API access (X without credits, or Instagram while Meta's app review is pending).

- An account's `publish_mode` is `auto` (the connector posts) or `assisted` (The owner posts by hand). An assisted account has no login token.
- Pre-flight still checks the platform's published limits (length, media counts) from its capabilities file, with no API call.
- At post time the job moves the target to `awaiting_owner` and pushes an amber "your turn" alert. The post screen offers Copy caption and "Post it yourself" (`handOffLink()`): one press copies the caption, saves the photos and opens the platform. Where the platform has a public share link (X, Bluesky, Threads, Mastodon, Telegram, Pinterest with a photo) its compose screen opens with the caption filled in; elsewhere its own create page opens.
- "Post it yourself" works on every account, before its time too, once the post is approved. `hand_off_target` (migration 0053) moves the target to `awaiting_owner` under a row lock with a compare-and-set, bumping its generation, so on an automatic account the publishing job's claim then finds nothing to send; if the job claimed first, the hand-off is refused. The choice sticks (`post_targets.by_hand_at`): moving the post to a new time keeps the account on hand-posting, the scheduler and publisher hand it over at its time, and a row guard refuses any send. Only `resume_auto_target` ("Post automatically again" on the post page, for someone who schedules without approval, checking the attempt number the page showed) turns automatic posting back on.
- Mark as posted takes an optional https link and sets `confirmation = owner_marked`: we record what the owner said and never claim we checked it.
- The sweeper re-sends a reminder a crash skipped, the same way it re-raises failure alerts.
