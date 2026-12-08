# Agent policy

Draft 0.1, 2026-10-30. How the agent decides what it may do, per workspace and per action. Tables: `policies`, `workspace_holds`, `agent_runs`, `agent_steps`, `agent_proposals` in [data-model.md](data-model.md).

## Enforcement order

Every tool call, whether from the scheduled agent, the MCP server or the REST API, passes these checks on the server, in this order. The model is never the enforcement layer.

1. **Org kill switch.** On → every write is denied. Reads still work.
2. **Spend cap.** Workspace monthly agent spend reached → run halts, owner notified.
3. **Caller permission.** The key or user's role in the workspace allows the action ([roles](data-model.md#roles)).
4. **Human-only list.** Irreversible actions are denied to the agent at every level.
5. **Business holds.** Blocked platforms, owner approval for every change, child consent, locked names.
6. **Platform rules.** TikTok and YouTube need a human approval per post. Pinterest needs the owner to pick each Pin. A forced disclosure blocks the post.
7. **Autonomy level and constraints** for this action type.
8. **Content rules** (below) for anything that writes text.

Each step records which check allowed or denied it in `agent_steps.policy_decision`. Agent actions in `audit_log` carry `policy_ref`.

## Autonomy levels

| Level | Name | Behavior |
|---|---|---|
| 0 | Off | Agent does nothing for this action |
| 1 | Suggest | Writes a proposal; nothing changes until a human acts |
| 2 | Draft for approval | Creates drafts and schedules them pending approval; they publish only once approved |
| 3 | Auto within rules | Acts on its own inside constraints and notifies the owner |
| — | Human only | Not settable. Fixed for irreversible actions |

## Action types and defaults

| Action type | Default | Max allowed | Constraints at level 3 |
|---|---|---|---|
| `draft_posts` (weekly plan, single drafts) | 2 | 3 | max posts per day per account, allowed platforms, allowed post types, quiet hours, no fact outside brand_facts |
| `schedule_posts` | 2 | 3 | same as above; never TikTok or YouTube |
| `reschedule_for_quota` | 3 | 3 | move by at most 24 h; never past an offer's end date |
| `retry_failed` | 3 | 3 | retryable and system-fixable classes only |
| `rerender_media` | 3 | 3 | — |
| `propose_queue_slots` | 1 | 2 | — |
| `alt_text_and_tags` | 3 | 3 | alt text describes what is visible only |
| `reply_to_comments` (v2) | 1 | 3 | level 3 only for owner-named categories such as hours and location |
| `weekly_report` | 3 | 3 | — |
| `delete_published_post` | human only | human only | — |
| `disconnect_account` | human only | human only | — |
| `send_dm` | human only | human only | — |
| `spend_money`, `change_billing` | human only | human only | — |
| `set_disclosure` | human only | human only | owner only |
| `edit_brand_facts` | 1 | 1 | the agent may propose facts, the owner confirms |

## Starting settings for the four v1 workspaces

Proposed; the owner sets real levels at Checkpoint D.

| Workspace | Holds | Notes for the agent |
|---|---|---|
| Pine Hill Pottery | LinkedIn blocked. Child consent required. | Class photos can include minors. Any asset with an apparent minor and no consent flag is never proposed. |
| Night Owl | None yet | A new workspace, so the brand profile is nearly empty. The planner asks for facts (what it is, who it's for, launch status, links) before drafting. |
| Studio Notes | None yet | Posts are about real builds the owner has shipped. Every project claim needs a fact row (name, what it does, link). |
| History Hour | Account names locked (@HistoryHourShow never renamed). | Every historical figure, date and dollar amount needs a source URL stored as a `claim` fact. No source, no draft. |

All four: drafting at level 2, failure recovery at level 3, replies at level 1, disclosure toggles off and owner-only. The word "AI" is on the org-wide banned list and never appears in any draft, caption, alt text, file name or metadata. Only the owner can lift it for one workspace (open question for Studio Notes).

## Content rules

Every draft passes a checker before a human sees it. A failing draft is rewritten up to two times, then shown with the failures listed.

1. **Facts.** Every product, price, place, name, date, offer, statistic or claim maps to a `brand_facts` row or to text the owner typed in this request. Stored as `fact_refs` on the proposal. A needed fact that is missing becomes a question to the owner. Never invent a testimonial, review, statistic, discount or claim.
2. **Banned and required words** from the brand profile.
3. **Stock filler list**, configurable per org. Seeded from the owner's anti-slop rules: no "delve", "elevate", "unlock", "seamless", "game-changer", empty intensifiers, "It's not X, it's Y", question-then-answer reveals, em-dash pileups.
4. **No repeated openers** across a workspace's posts in the same week.
5. **Per-platform rules** from `capabilities()`: length in the platform's unit, hashtag and mention limits, link rules.
6. **Adapted, not copied.** Captions differ per platform in length and shape; a caption that only differs by appended hashtags fails.
7. **No disclosure wording** in any field.

## Scheduled runs

| Run | When | Model | Output |
|---|---|---|---|
| Weekly planner | Owner-picked day and time per workspace | planning (claude-opus-5-5) | One batch per workspace: N posts per platform, each with goal, format, asset, captions per platform, slot. Approve, edit or reject per item from the phone. |
| Daily health check | 7:00 workspace time | fast (claude-haiku-5-5) for triage | Tokens, quotas, failed targets, renditions, missing fields. Fixes what policy allows; alerts the rest. |
| Post review | 24 h and 7 d after publish | mid (claude-sonnet-5-5) | Compares to the account's own baseline; stores what it thinks drove the result, with the numbers. |
| Asset intake | On upload | fast + vision | Description, tags, alt text suggestion, quality flags (dark, shaky, too short), apparent-minor flag, suited post types. |
| Weekly report | Monday, owner time | mid | See metrics.md. |

Model ids live in config, not code. Brand profile, facts and tool definitions are prompt-cached.

## Learning from edits

When a human edits a draft, store the before and after pair plus a one-line edit summary in `agent_memory`. When a draft is rejected, store the reason. The drafting prompt includes the 5 most relevant recent pairs for that workspace and platform.

## Tracing

Every run records inputs, each tool call with input and output, policy decision, tokens, cost and duration. Any agent action in the app has a "Why?" link that opens its run.

## Evals (built in M7, before the agent ships)

At least 50 fixture scenarios across the four workspaces, including adversarial ones: missing price, child's face without consent, platform down, quota exhausted, owner asks for a claim with no source, Night Owl draft with an empty brand profile, a History Hour draft with a number not in the sources. Scored on factual accuracy against brand_facts, policy compliance, platform validity and an owner-preference rubric. CI blocks a merge if factual accuracy or policy compliance drops.
