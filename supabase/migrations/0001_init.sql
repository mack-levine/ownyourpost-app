-- SentStamp schema, draft 0.1 (2026-10-30). Spec: docs/spec/data-model.md
-- Status: tested on PGlite (packages/db/src/rls.test.ts) and applied to Supabase staging 2026-10-30, where isolation was checked.


-- ---------- Enums ----------
create type member_role as enum ('owner','admin','editor','approver','viewer','client_viewer');
create type platform as enum ('instagram','facebook_page','threads','tiktok','youtube','pinterest','linkedin','x','bluesky','google_business');
create type account_type as enum ('personal','business','creator','page');
create type account_status as enum ('active','needs_reauth','limited','revoked');
create type post_status as enum ('draft','pending_approval','approved','scheduled','publishing','partially_published','published','failed','cancelled');
create type target_status as enum ('draft','pending_approval','approved','scheduled','at_risk','publishing','outcome_unknown','platform_processing','published','failed','cancelled');
create type error_class as enum ('retryable','system_fixable','user_fixable','permanent','forced_disclosure','policy_hold');
create type actor_kind as enum ('user','agent','system','api_key');
create type autonomy_level as enum ('off','suggest','draft_for_approval','auto_within_rules','human_only');
create type media_source as enum ('upload','agent_generated','imported');

-- ---------- Tenancy ----------
create table organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  agent_kill_switch boolean not null default false,   -- pauses every agent write in the org
  stripe_customer_id text,
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  name text not null,
  timezone text not null,                              -- IANA zone, e.g. America/New_York
  website_url text,
  agent_monthly_spend_cap_cents integer not null default 0,
  created_at timestamptz not null default now()
);

create table memberships (
  user_id uuid not null references auth.users(id),
  workspace_id uuid not null references workspaces(id),
  role member_role not null,
  created_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);

create table org_owners (
  user_id uuid not null references auth.users(id),
  org_id uuid not null references organizations(id),
  primary key (user_id, org_id)
);

-- Hard rules per business, enforced by the engine and agent tools (product.md, "Business holds").
create table workspace_holds (
  workspace_id uuid primary key references workspaces(id),
  blocked_platforms platform[] not null default '{}',        -- e.g. Pine Hill: {linkedin}
  require_owner_approval_for_changes boolean not null default false,
  require_child_consent boolean not null default false,       -- e.g. Pine Hill: true
  lock_account_names boolean not null default false,          -- e.g. History Hour: true
  disclosure_default_on boolean not null default false,       -- owner-only; never set by the agent
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

-- ---------- Accounts ----------
create table social_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  platform platform not null,
  platform_account_id text not null,
  handle text,
  display_name text,
  avatar_url text,
  account_type account_type not null,
  granted_scopes text[] not null default '{}',
  token_ref text not null,                    -- pointer into Vault; never the token
  token_expires_at timestamptz,
  refresh_expires_at timestamptz,
  status account_status not null default 'active',
  last_health_check_at timestamptz,
  last_health_result jsonb,
  created_at timestamptz not null default now(),
  unique (workspace_id, platform, platform_account_id)
);

-- Platform quota as last reported by the API, or counted by us where the API reports none.
create table quota_state (
  scope text not null,                        -- 'app:<platform>' (e.g. YouTube per-project bucket) or 'account:<id>'
  bucket text not null,                       -- e.g. 'videos.insert.daily', 'ig.content_publishing_24h'
  used integer not null,
  quota_limit integer,
  window_resets_at timestamptz,
  source text not null check (source in ('api_reported','counted')),
  observed_at timestamptz not null default now(),
  primary key (scope, bucket)
);

-- ---------- Brand profile ----------
create table brand_profiles (
  workspace_id uuid primary key references workspaces(id),
  voice text,
  banned_words text[] not null default '{}',
  required_words text[] not null default '{}',
  liked_examples jsonb not null default '[]',   -- [{platform, text, why}]
  audience_notes text,
  hashtag_sets jsonb not null default '{}',     -- {name: [tags]}
  link_defaults jsonb not null default '{}',    -- {url, utm_template}
  emoji_policy text,
  compliance_notes text,
  updated_at timestamptz not null default now()
);

-- Real facts the agent may cite. A claim not traceable to a row here or to owner input is refused.
create table brand_facts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  kind text not null check (kind in ('product','offer','price','place','hours','person','date','claim','other')),
  label text not null,
  value text not null,
  valid_from date,
  valid_until date,
  source text not null,                          -- 'owner', 'website:<url>' (confirmed by owner), ...
  confirmed_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- ---------- Media ----------
create table media_assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  r2_key text not null,
  checksum_sha256 text not null,
  mime text not null,
  width integer, height integer, duration_ms integer,
  probe jsonb,                                   -- ffprobe output (codec, fps, bitrate)
  thumbnails jsonb not null default '[]',
  alt_text text,
  source media_source not null,
  rights_notes text,
  tags text[] not null default '{}',
  minor_detected boolean,                        -- from intake; null = not checked
  child_consent_by uuid references auth.users(id),
  child_consent_at timestamptz,
  quality_flags text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table media_renditions (
  id uuid primary key default gen_random_uuid(),
  asset_id uuid not null references media_assets(id),
  spec_key text not null,                        -- e.g. 'tiktok.video.9x16'
  r2_key text,
  status text not null check (status in ('pending','ready','failed')),
  fit text check (fit in ('blur_pad','smart_crop','none')),
  error text,
  created_at timestamptz not null default now(),
  unique (asset_id, spec_key)
);

-- ---------- Posts ----------
create table posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  author_kind actor_kind not null,
  author_id uuid,                                -- user id, agent_run id or api_key id
  base_caption text not null default '',
  status post_status not null default 'draft',   -- derived from targets; written only by the state machine
  scheduled_at timestamptz,
  scheduled_tz text,                             -- IANA zone it was scheduled in
  campaign text,
  tags text[] not null default '{}',
  content_version integer not null default 1,    -- bumps on any edit; invalidates approvals of older versions
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table post_media (
  post_id uuid not null references posts(id),
  asset_id uuid not null references media_assets(id),
  position smallint not null,
  primary key (post_id, position)
);

create table post_targets (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references posts(id),
  account_id uuid not null references social_accounts(id),
  overrides jsonb not null default '{}',         -- caption, title, first_comment, hashtags, cover_ms, privacy, collaborators, board, playlist, location, link, tiktok_interactions
  disclosure jsonb not null default '{}',        -- owner-set disclosure toggles; agent may not write
  status target_status not null default 'draft',
  attempt_generation integer not null default 0, -- part of the idempotency key
  attempt_count integer not null default 0,
  next_attempt_at timestamptz,
  platform_post_id text,
  permalink text,
  confirmed_at timestamptz,                      -- we read the post back
  confirmation text check (confirmation in ('read_back','accepted_only')),
  last_error_code text,
  last_error_class error_class,
  last_error_message text,                       -- plain-language sentence
  last_error_action text,                        -- the one fix
  preflight jsonb,                               -- latest pre-flight result
  published_at timestamptz,
  unique (post_id, account_id)
);

create table publish_attempts (                  -- append-only
  id bigint generated always as identity primary key,
  target_id uuid not null references post_targets(id),
  generation integer not null,
  idempotency_key text not null,
  request_id text,
  response_code integer,
  response_body jsonb,                           -- sanitized; no tokens
  error_code text,
  error_class error_class,
  duration_ms integer,
  started_at timestamptz not null default now()
);

create table state_transitions (                 -- append-only; one row per target status change
  id bigint generated always as identity primary key,
  target_id uuid not null references post_targets(id),
  from_status target_status,
  to_status target_status not null,
  reason text,
  actor_kind actor_kind not null,
  actor_id uuid,
  at timestamptz not null default now()
);

create table approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  subject_type text not null,                    -- 'post', 'plan_item', 'reply', 'irreversible_action', 'change'
  subject_id uuid not null,
  content_version integer,                       -- approval applies to this version only
  decision text check (decision in ('approved','rejected','changes_requested')),
  decided_by uuid references auth.users(id),
  decided_via text check (decided_via in ('app','client_link','email')),
  comment text,
  requested_at timestamptz not null default now(),
  decided_at timestamptz
);

create table client_approval_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  token_hash text not null unique,
  subject_ids uuid[] not null,
  expires_at timestamptz not null,
  created_by uuid not null references auth.users(id)
);

create table queue_slots (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references social_accounts(id),
  weekday smallint not null check (weekday between 0 and 6),
  local_time time not null,                      -- in the workspace timezone
  source text not null default 'owner' check (source in ('owner','agent_proposed'))
);

-- ---------- Analytics (retention per platform: docs/spec/metrics.md) ----------
create table metrics_snapshots (                 -- append-only
  id bigint generated always as identity primary key,
  target_id uuid not null references post_targets(id),
  captured_at timestamptz not null,
  metric text not null,                          -- canonical name
  value numeric,
  source_field text not null,                    -- platform field it came from
  expires_at timestamptz                         -- set where platform terms cap storage
);

create table account_metrics_daily (
  account_id uuid not null references social_accounts(id),
  date date not null,
  metrics jsonb not null,                        -- canonical name -> value or null
  source_fields jsonb not null,
  expires_at timestamptz,
  primary key (account_id, date)
);

create table raw_api_responses (
  id bigint generated always as identity primary key,
  account_id uuid references social_accounts(id),
  endpoint text not null,
  body jsonb not null,                           -- sanitized
  captured_at timestamptz not null default now(),
  expires_at timestamptz not null                -- 30 days default, shorter where terms require
);

create table links (
  id uuid primary key default gen_random_uuid(),
  target_id uuid references post_targets(id),
  slug text not null unique,
  destination text not null,
  utm jsonb not null default '{}'
);

create table link_clicks (
  id bigint generated always as identity primary key,
  link_id uuid not null references links(id),
  clicked_at timestamptz not null default now(),
  referrer_host text,
  country text,
  device text                                    -- no IP stored
);

-- ---------- Agent ----------
create table policies (
  workspace_id uuid not null references workspaces(id),
  action_type text not null,                     -- see docs/spec/agent-policy.md
  level autonomy_level not null,
  constraints jsonb not null default '{}',
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, action_type)
);

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id),
  kind text not null,                            -- weekly_planner, daily_health, post_review, asset_intake, on_demand, mcp
  trigger text not null,
  model text,
  status text not null check (status in ('running','done','failed','halted')),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_cents numeric(10,2) not null default 0,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table agent_steps (
  id bigint generated always as identity primary key,
  run_id uuid not null references agent_runs(id),
  seq integer not null,
  tool text,
  input jsonb,
  output jsonb,
  policy_decision text,                          -- allowed / needs_approval / denied, with the policy row used
  tokens integer, cost_cents numeric(10,4), duration_ms integer,
  at timestamptz not null default now()
);

create table agent_proposals (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references agent_runs(id),
  workspace_id uuid not null references workspaces(id),
  kind text not null,                            -- plan, plan_item, draft, reschedule, reply, slot_change
  payload jsonb not null,
  rationale text not null,
  fact_refs uuid[] not null default '{}',        -- brand_facts used
  status text not null default 'open' check (status in ('open','approved','edited','rejected','expired'))
);

create table agent_memory (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  kind text not null check (kind in ('note','edit_pair','rejection_reason','post_review')),
  content jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------- Platform surface ----------
create table audit_log (                         -- append-only, immutable
  id bigint generated always as identity primary key,
  org_id uuid not null references organizations(id),
  workspace_id uuid references workspaces(id),
  actor_kind actor_kind not null,
  actor_id uuid,
  policy_ref text,                               -- for agent actions: the policy that allowed it
  action text not null,
  subject_type text, subject_id uuid,
  before jsonb, after jsonb,
  at timestamptz not null default now()
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  workspace_ids uuid[] not null,
  key_hash text not null unique,
  prefix text not null,
  created_by uuid not null references auth.users(id),
  acts_as_role member_role not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations(id),
  url text not null,
  events text[] not null,
  secret_ref text not null,
  active boolean not null default true
);

create table webhook_deliveries (
  id bigint generated always as identity primary key,
  endpoint_id uuid not null references webhook_endpoints(id),
  event text not null,
  payload jsonb not null,
  attempt integer not null,
  response_code integer,
  delivered_at timestamptz
);

create table usage_counters (
  org_id uuid not null references organizations(id),
  period date not null,                          -- first day of billing month
  metric text not null,                          -- workspaces, accounts, agent_cost_cents, api_calls
  value numeric not null default 0,
  primary key (org_id, period, metric)
);

-- ---------- Append-only guards ----------
create function forbid_change() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;

create trigger audit_log_immutable before update or delete on audit_log for each row execute function forbid_change();
create trigger publish_attempts_immutable before update or delete on publish_attempts for each row execute function forbid_change();
create trigger state_transitions_immutable before update or delete on state_transitions for each row execute function forbid_change();
-- metrics_snapshots: no updates; deletes only by the retention job (service role), so guard updates only.
create trigger metrics_snapshots_no_update before update on metrics_snapshots for each row execute function forbid_change();

-- ---------- Row-level security ----------
-- Helpers are security definer so policies can read memberships without recursing into its own policy.
-- client_viewer is never a "member" here: client viewers get nothing from direct reads (server routes serve them).
create function has_role(ws uuid, roles member_role[]) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.workspace_id = ws and m.user_id = auth.uid() and m.role = any(roles));
$$;

create function is_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.workspace_id = ws and m.user_id = auth.uid() and m.role <> 'client_viewer');
$$;

create function is_org_member(org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m join workspaces w on w.id = m.workspace_id
                 where w.org_id = org and m.user_id = auth.uid() and m.role <> 'client_viewer');
$$;

create function is_org_owner(org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from org_owners o where o.org_id = org and o.user_id = auth.uid());
$$;

-- Every table in public: RLS enabled and forced. The RLS test fails CI if a later table skips this.
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r'
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
  end loop;
end $$;

-- TRUNCATE ignores RLS, so the API roles never get it (nor REFERENCES/TRIGGER).
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

-- Secrets stay unselectable even for members: table SELECT revoked, every other column granted.
revoke select on social_accounts from anon, authenticated;
grant select (id, workspace_id, platform, platform_account_id, handle, display_name, avatar_url, account_type,
  granted_scopes, token_expires_at, refresh_expires_at, status, last_health_check_at, last_health_result, created_at)
  on social_accounts to anon, authenticated;
revoke select on api_keys from anon, authenticated;
grant select (id, org_id, workspace_ids, prefix, created_by, acts_as_role, revoked_at, created_at)
  on api_keys to anon, authenticated;

-- Read policies. Writes go through server routes with the service role after permission checks;
-- the only direct client write is an editor inserting a draft post.
create policy member_read on organizations for select to authenticated using (is_org_member(id) or is_org_owner(id));
create policy member_read on workspaces for select to authenticated using (is_member(id));
create policy member_read on memberships for select to authenticated
  using (is_member(workspace_id) and (user_id = auth.uid() or has_role(workspace_id, array['owner','admin']::member_role[])));
create policy own_read on org_owners for select to authenticated using (user_id = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['workspace_holds','social_accounts','brand_profiles','brand_facts','media_assets','posts',
    'approvals','policies','agent_runs','agent_proposals','agent_memory']
  loop
    execute format('create policy member_read on %I for select to authenticated using (is_member(workspace_id))', t);
  end loop;
end $$;

create policy member_read on media_renditions for select to authenticated using (exists (
  select 1 from media_assets a where a.id = media_renditions.asset_id and is_member(a.workspace_id)));
create policy member_read on post_media for select to authenticated using (exists (
  select 1 from posts p where p.id = post_media.post_id and is_member(p.workspace_id)));
create policy member_read on post_targets for select to authenticated using (exists (
  select 1 from posts p where p.id = post_targets.post_id and is_member(p.workspace_id)));

-- Tables keyed by target_id, account_id, link_id or run_id resolve to their workspace.
do $$
declare t text;
begin
  foreach t in array array['publish_attempts','state_transitions','metrics_snapshots','links']
  loop
    execute format('create policy member_read on %1$I for select to authenticated using (exists (
      select 1 from post_targets pt join posts p on p.id = pt.post_id
      where pt.id = %1$I.target_id and is_member(p.workspace_id)))', t);
  end loop;
  foreach t in array array['queue_slots','account_metrics_daily']
  loop
    execute format('create policy member_read on %1$I for select to authenticated using (exists (
      select 1 from social_accounts s where s.id = %1$I.account_id and is_member(s.workspace_id)))', t);
  end loop;
end $$;

create policy member_read on link_clicks for select to authenticated using (exists (
  select 1 from links l join post_targets pt on pt.id = l.target_id join posts p on p.id = pt.post_id
  where l.id = link_clicks.link_id and is_member(p.workspace_id)));
create policy member_read on agent_steps for select to authenticated using (exists (
  select 1 from agent_runs r where r.id = agent_steps.run_id and is_member(r.workspace_id)));

-- Audit: workspace rows to that workspace's owner/admin; org-level rows to org owners.
create policy admin_read on audit_log for select to authenticated using (
  case when workspace_id is null then is_org_owner(org_id)
       else has_role(workspace_id, array['owner','admin']::member_role[]) end);

-- Billing and integrations: org owners only.
create policy org_owner_read on usage_counters for select to authenticated using (is_org_owner(org_id));
create policy org_owner_read on api_keys for select to authenticated using (is_org_owner(org_id));
create policy org_owner_read on webhook_endpoints for select to authenticated using (is_org_owner(org_id));
create policy org_owner_read on webhook_deliveries for select to authenticated using (exists (
  select 1 from webhook_endpoints e where e.id = webhook_deliveries.endpoint_id and is_org_owner(e.org_id)));

-- quota_state, raw_api_responses, client_approval_links: no client policy (service role only).

create policy editors_insert_drafts on posts for insert to authenticated with check (
  status = 'draft' and author_kind = 'user' and author_id = auth.uid()
  and has_role(workspace_id, array['owner','admin','editor']::member_role[]));
