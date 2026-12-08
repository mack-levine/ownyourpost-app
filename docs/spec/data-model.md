# Data model

Draft 0.1, 2026-10-30. The schema itself is [supabase/migrations/0001_init.sql](../../supabase/migrations/0001_init.sql). Status: tested on PGlite (Postgres 18 in WASM) by `packages/db/src/rls.test.ts`; unverified on Supabase Postgres.

## Choices beyond the brief's minimum

| Addition | Why |
|---|---|
| `workspace_holds` | Business rules the engine enforces: blocked platforms (Pine Hill never on LinkedIn), owner approval for every change, child consent required (Pine Hill), account names locked (History Hour). |
| `brand_facts` as rows, not a text blob | The agent must cite the fact behind every price, place, offer or claim. A proposal stores `fact_refs`; a claim with no fact row is refused. |
| Target states `at_risk`, `outcome_unknown`, `platform_processing` | The wedge. `outcome_unknown` stops a retry until we have looked for the post on the platform. |
| `confirmed_at` and `confirmation` on targets | Proof of delivery: `read_back` when we read the post through the API, `accepted_only` when the platform gives no read scope. |
| `state_transitions` (append-only) | Every target status change with reason and actor, so the post detail page can show exactly what happened and when. |
| `quota_state` | Platform quota as the API reports it, or our own count where it reports none. Feeds pre-flight and the rate limiter. Scope `app:youtube` covers the shared per-project upload bucket. |
| `content_version` on posts, `approvals.content_version` | Editing content after approval invalidates the approval (carried over from v0.2). |
| `expires_at` on metric tables | Per-platform storage limits from [metrics.md](metrics.md). A daily job deletes expired rows. |
| `link_clicks` without IP | First-party attribution without storing personal data we do not need. |

## Roles

| Action | owner | admin | editor | approver | viewer | client_viewer |
|---|---|---|---|---|---|---|
| See calendar, posts, analytics | yes | yes | yes | yes | yes | shared items only |
| Create and edit drafts | yes | yes | yes | no | no | no |
| Approve posts | yes | yes | if workspace allows | yes | no | via approval link |
| Schedule without approval | yes | yes | if approval is off | no | no | no |
| Connect accounts | yes | yes | no | no | no | no |
| Disconnect account, delete published post | yes, with confirm | yes, with confirm | no | no | no | no |
| Edit brand profile and facts | yes | yes | suggest only | no | no | no |
| Set agent policies and holds | yes | no | no | no | no | no |
| Billing, API keys, webhooks | yes | keys and webhooks | no | no | no | no |

The org owner has owner role in every workspace of the org. Approval for irreversible actions always needs owner or admin, whatever the autonomy level.

## Enforcement layers

1. **RLS** on every table, `force row level security`. Clients read only workspaces they belong to.
2. **Server routes** do all writes that matter (scheduling, tokens, policies, holds) with the service role, after a permission check in one module shared by the app, REST API, MCP server and agent tools.
3. **Append-only triggers** on `audit_log`, `publish_attempts`, `state_transitions` and `metrics_snapshots`.
4. **Tokens** live in Supabase Vault. `social_accounts.token_ref` is a pointer. Only publishing and metrics jobs decrypt.

RLS tests in M2 must prove a user in workspace A cannot read anything in workspace B through tables, storage URLs, the REST API, the MCP server or agent tools.

## RLS policy set (2026-10-30)

- `is_member()` excludes `client_viewer`. Client viewers read nothing directly; server routes serve them shared items.
- Members (any role but `client_viewer`) read their workspace's rows in every workspace table. Child tables resolve the workspace through their parent (`post_targets` through `posts`, `queue_slots` through `social_accounts`, and so on).
- `organizations`: members of any workspace in the org, plus org owners. `memberships`: your own row, or every row if you are owner/admin there. `org_owners`: your own rows.
- `audit_log`: workspace rows to that workspace's owner/admin; org-level rows (no workspace) to org owners.
- `usage_counters`, `api_keys`, `webhook_endpoints`, `webhook_deliveries`: org owners only.
- `quota_state`, `raw_api_responses`, `client_approval_links`: no client policy, service role only.
- `social_accounts.token_ref` and `api_keys.key_hash` are never selectable by `anon` or `authenticated`: table SELECT is revoked and every other column is granted, so `select *` fails for clients and app code lists columns. A column added later is not client-readable until granted.
- The only client write: owner/admin/editor inserts a post with `status = 'draft'`, `author_kind = 'user'` and `author_id = auth.uid()`.
- `anon` and `authenticated` lose TRUNCATE, REFERENCES and TRIGGER, since TRUNCATE ignores RLS.
- The RLS loop now covers every table in `public`, and a catalog test fails CI if any public table lacks enabled and forced RLS.
- Policy helpers are `security definer` and rely on their owner bypassing RLS on `memberships` (superuser on PGlite; Supabase's `postgres` role, unverified).

## Publishing engine additions (M3, migrations 0003 and 0004)

- `post_targets.next_attempt_at` is renamed `due_at`: when the engine acts next. Null means the post's slot.
- New `post_targets` columns: `post_type`, `media` (rendition refs for that platform), `scheduled_by`, `time_sensitive`, `priority`, `failures`, `rerenders`, `first_attempt_at`, `attempt_started_at`, `retry_deadline`, `lease_until`, `claim_token`, `next_check_at`, `check_deadline`, `poll_count`, `last_error_affects_account`, `alerted_at`, `preflight_at`, `quota_moves`, `job_seq`, `job_due_at`, `job_run_id`.
- `alerts`: the red banner. One open row per `dedupe_key` (account or post). Members of the business can read their own business's alerts; only the service role writes.
- `rate_buckets`: token buckets per platform app and per account. Service role only.
- `engine_transitions()`: the allowed status changes as a SQL function, identical to `packages/engine/src/states.ts` (a test checks).
- `engine_targets` view and the `engine_*` functions: the only way the engine reads and writes targets. Service role only.
- `media_record_renditions(asset, result)`: writes the render job's results into `media_renditions` and `media_assets`.

## Open items for M2

- Storage bucket policies for R2 signed URLs (short-lived, workspace-scoped key prefix).
- Whether `metrics_snapshots` moves to a partitioned table once volume is known.
- Client approval links: token hashing and expiry checks live in a server route; no RLS policy grants anonymous access.
