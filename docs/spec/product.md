# Product spec

Version 0.1, 2026-10-30. Product name SentStamp (chosen 2026-10-30; working name was Social Desk). Status: draft for Checkpoint B.

## What v1 wins on

Approved at Checkpoint A: **proof that every post went out, for every business, from one screen.** The four gaps behind it: proof of delivery, quota and token foresight, a cross-business control room, and honest failure explanations. The agent drafting a week from each business's real facts is the second headline.

Every design choice below is checked against one question: does this make it more certain that the owner knows, without looking hard, whether each post went out?

## The four promises, made concrete

| Promise | What the owner sees | Evidence that it works |
|---|---|---|
| Every post has proof | Each target shows one of: a live link we opened and confirmed after publishing, a plain-language failure with one fix, or "checking" for at most 10 minutes | Chaos test (M3): 1,000 posts, zero lost, zero duplicates, zero targets left without an outcome |
| Problems show up before the post time | A pre-flight check when scheduled and again 30 minutes before. Amber "at risk" badge with the reason and the fix | Pre-flight catches an expired token, a used-up quota and a missing rendition in tests |
| One screen for all businesses | Home is the All businesses board: today and the week, one row per business, every target's state | 375px walkthrough (M5) |
| Failures say what happened | "TikTok is holding Pine Hill's video as possible spam. These clear in 24 to 48 hours. Nothing to do yet; we'll check again at 6pm." | Every known error code in the error catalog has a sentence and an action (M3, M4) |

## Personas

Ranked for v1. The first is who we build for; the other two must not be blocked.

1. **Multi-business owner** (primary). Runs 2 to 10 small businesses, spends 1 to 5 hours a week on social, mostly from a phone. Wants to know "did it go out" and "did it bring customers".
2. **Freelancer or small agency.** 5 to 40 client brands. Needs client approval links, per-client reports, and certainty that one client never sees another's data. v1 ships roles and approval links; white label waits for v2.
3. **Developer or outside agent.** Drives the product through the REST API or MCP server with exactly the permissions and autonomy limits of the key's owner.

## Core jobs and target times

| Job | Target | v1 design that hits it |
|---|---|---|
| Connect a new business and its 6 accounts | under 4 minutes | "Add business" asks name, timezone and website, then shows one Connect button per platform. Brand profile is filled later or drafted by the agent from the website for the owner to confirm. |
| One video into posts for 6 platforms with tailored captions | under 90 seconds of human time | Share from phone, pick business, the agent proposes per-platform captions, the owner reviews tabs and taps Schedule. Validation runs as they type. |
| Fill a week across 3 businesses with the agent | under 10 minutes, mostly approving | Weekly plan arrives as one batch per business. Swipe to approve, tap to edit, reject with a reason. |
| Know whether every post went out | glanceable, plus a push alert within 2 minutes of a failure | All businesses board; push plus email on failure; red banner until resolved. |
| Weekly "what worked" per business | automatic, readable in 2 minutes | Monday report: what went out, what failed, top and bottom post with the reason, one change, one experiment. |

## Information architecture

```
Organization (billing owner)
└── Workspace (one per business or client brand)
    ├── Connected accounts
    ├── Brand profile (the facts the agent may use)
    ├── Media library
    ├── Posts → targets (one per account)
    ├── Queue slots per account
    ├── Analytics
    ├── Agent settings and policies
    └── Members with roles
```

Roles per workspace: owner, admin, editor, approver, viewer, client_viewer. Permissions are in [data-model.md](data-model.md#roles).

## Screens

Mobile first. Every screen works at 375px. Desktop adds width, never features.

| Screen | Purpose | v1 |
|---|---|---|
| **All businesses** (home) | Today and this week across every workspace. One row per business: posts due, published with links, at risk, failed. Tapping a failure opens its fix. | Yes |
| **Calendar** | Week and month. Filter by business, platform, status, campaign. Color by business. Empty queue slots shown as gaps. Drag to reschedule on desktop; long-press then pick a time on mobile. | Yes |
| **Composer** | One base caption, one tab per platform. Each tab shows its own counter, preview, fields and inline validation. | Yes |
| **Post detail** | The proof page. Each target: state, live link, attempts with times, plain error and fix, and later the metrics curve. | Yes |
| **Agent inbox** | Weekly plans and single drafts waiting for approval; agent activity log; "why did this happen" for any agent action. | Yes |
| **Queue** | Recurring time slots per account. | Yes |
| **Media library** | Uploads, renditions, alt text, tags, consent flags. | Yes |
| **Analytics** | Per business and All businesses: top posts, format comparison, time-of-day heatmap, follower growth. | M6 |
| **Inbox** (comments, DMs) | Designed now, built after v1. | v2 |
| **Settings** | Accounts with health, members, brand profile, policies, billing, API keys, webhooks. | Yes |

## Post and target states

The full state machine lives in [connectors.md](connectors.md#target-state-machine). Owner-facing states map to four colors only:

| Color | Means | Internal states |
|---|---|---|
| Grey | Not scheduled yet | draft, pending_approval, approved, cancelled |
| Blue | Scheduled, pre-flight passing | scheduled |
| Amber | Needs a look before it goes, or in flight | at_risk (pre-flight failed), publishing, outcome_unknown, platform_processing |
| Green | Live, with the link confirmed | published |
| Red | Did not go out | failed |

A logical post's status is derived from its targets. A post with 5 green and 1 red targets is "partially published" and shows red on the board until the red one is resolved or dismissed by a human.

**outcome_unknown** is the key new state. If a publish call times out or returns a server error after the platform may have accepted it, we do not retry. We look for the post (status endpoint, or recent posts matched by caption hash and time window). Found: green with the link. Not found after the check window: retry with the next attempt generation. This is the guard against Instagram's "500 but it posted" double posts.

## Proof of delivery

After the platform says a post is live, we confirm it ourselves:

1. Read the post back by its ID through the API (and its permalink where the API gives one).
2. Store the permalink and the time we confirmed it.
3. Where the API cannot read the post back (for example personal LinkedIn posting has no read scope), the target shows "accepted by LinkedIn" with the returned ID instead of "confirmed", so we never claim more than we checked.

## Pre-flight

Runs when a target is scheduled and again at T-30 minutes. Checks, from `capabilities()` and live state:

- Token valid and not expiring before the post time.
- Platform quota: remaining count for the day (read from the API where it reports one, our own counter where it does not), including YouTube's shared per-project bucket and TikTok's 15-per-creator cap.
- Media rendition ready and within spec.
- Required fields present (YouTube title, Pinterest board, TikTok privacy and consent).
- Disclosure: if the platform forces a disclosure on this post, block and ask the owner.
- Child consent: media flagged as showing an apparent minor needs a consent flag recorded by a human.
- Business holds (see below).

Fixable automatically under policy: re-render media, move to the next slot when quota is short (and tell the owner). Everything else becomes an amber at-risk badge plus a push alert while there is still time.

## Platforms in v1

Build order: Bluesky, Facebook Pages and Instagram, Threads, YouTube, TikTok, Pinterest, LinkedIn, Google Business Profile, then X only after a cost approval.

Platform rules that shape the product, whatever the review outcome:

- **TikTok and YouTube**: a human approves every post. The agent may draft and schedule pending approval but can never publish on its own.
- **Pinterest**: the owner picks each Pin.
- **TikTok posting screen** shows the 12 required elements exactly ([tiktok.md](../platforms/tiktok.md)), with no watermarks or added promotion.
- **Disclosure toggles** (Instagram, Facebook, TikTok, YouTube, X, Pinterest): a per-post control the account owner sets, default off at the workspace level, never set by the agent.

## Business holds

Workspace-level hard rules the engine enforces, set by the org owner:

- **Platform block list per workspace.** Example: Pine Hill Pottery never posts to LinkedIn. The Connect button is hidden and the agent cannot propose it.
- **Change approval.** A workspace can require the org owner's approval for every change, not only publishing: every draft, edit, reschedule and connection waits for the owner.
- **Name lock.** A workspace can lock account handles and display names so nothing renames them. On for History Hour (@HistoryHourShow is never renamed).
- **Child consent.** A workspace can require a recorded consent flag on any media with an apparent minor. On by default for Pine Hill Pottery.

## The agent in v1

Detailed in [agent-policy.md](agent-policy.md). Summary:

- Weekly planner per business, daily health check, post-publish review at 24 hours and 7 days, asset intake.
- Drafts only from the brand profile and the owner's own input. A missing fact becomes a question, never a guess.
- Defaults: drafting at level 2 (draft for approval), failure recovery at level 3 (auto within rules), comment replies at level 1. Irreversible actions are human only.
- Org-wide kill switch and a monthly spend cap per workspace.

## Notifications

| Event | Channel | Timing |
|---|---|---|
| Target failed | Push and email, red banner | within 2 minutes |
| Target at risk | Push, amber badge | when found, at least 30 minutes before post time |
| Token expiring | Daily digest; push at 3 days | 7 days ahead |
| Plan ready to approve | Push | when ready |
| Daily digest | Email | owner's chosen time, per org |
| Weekly report | Email and in app | Monday at the owner's chosen time, per workspace |

## Pricing and limits (proposal for Checkpoint B)

From the teardown's pricing table. To decide at M8; recorded here so the data model carries the counters.

- Metered on workspaces and connected accounts. Posts unlimited, since Post Bridge, Metricool and Publer all sell unlimited posts.
- Agent usage included up to a monthly allowance per workspace, then paused (not billed) until the next month or an upgrade. Credits only if real usage shows a need.
- Trial without a card, 14 days. Most references offer one.
- X billed as a pass-through add-on, because its API cost is per post ($0.015, or $0.20 with a link).
- Downgrade never breaks scheduled posts: they publish; new scheduling is blocked.

## Out of scope for v1

Inbox (v2), white label (v2), native mobile apps (PWA first), GA4 and Stripe/Shopify sales attribution (after short links prove useful), Instagram and Facebook stories if review delays them, X until cost approval.

## Open questions for the owner

1. Product name.
2. Owning entity and product domain, needed before any app review.
3. Monthly budget for infrastructure and model tokens. Until set, $0 is committed.
