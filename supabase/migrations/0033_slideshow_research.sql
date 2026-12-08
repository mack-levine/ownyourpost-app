-- Slideshow Studio research, per-business model keys, and agent tokens (2026-11-29).
-- Research stays off until the business opts in. The opt-in is a column on the brief.
-- Model keys and agent tokens are service-role only, like account secrets: the ciphertext
-- and the token hash are not readable by the signed-in client.

alter table slideshow_brands add column research_opt_in boolean not null default false;

create table slideshow_research_cache (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  query_key text not null,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  unique (workspace_id, query_key)
);
create index slideshow_research_cache_workspace on slideshow_research_cache (workspace_id, fetched_at desc);
alter table slideshow_research_cache enable row level security;
alter table slideshow_research_cache force row level security;
create policy member_read on slideshow_research_cache for select to authenticated using (is_member(workspace_id));
grant select on slideshow_research_cache to authenticated;

create table slideshow_model_keys (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'gemini')),
  ciphertext text not null,
  last4 text not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, provider)
);
alter table slideshow_model_keys enable row level security;
alter table slideshow_model_keys force row level security;

create table slideshow_mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  token_hash text not null unique,
  prefix text not null,
  label text not null default 'agent',
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
alter table slideshow_mcp_tokens enable row level security;
alter table slideshow_mcp_tokens force row level security;
