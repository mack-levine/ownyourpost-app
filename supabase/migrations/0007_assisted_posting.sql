-- Assisted posting, part 2. Spec: docs/spec/connectors.md#assisted-accounts.

-- 'auto' posts through the platform's API; 'assisted' reminds the owner, who posts by hand and marks it done.
-- An assisted account has no login token.
alter table social_accounts
  add column publish_mode text not null default 'auto' check (publish_mode in ('auto', 'assisted')),
  alter column token_ref drop not null,
  add constraint social_accounts_token_needed check (publish_mode = 'assisted' or token_ref is not null);

-- 'owner_marked': the owner said they posted it; we never read it back, so we don't claim we checked.
alter table post_targets drop constraint post_targets_confirmation_check;
alter table post_targets add constraint post_targets_confirmation_check
  check (confirmation in ('read_back', 'accepted_only', 'owner_marked'));

-- A copy of TRANSITIONS in packages/engine/src/states.ts (states.test.ts checks they match).
create or replace function engine_transitions() returns table (from_status target_status, to_status target_status)
language sql immutable set search_path = public as $$ values
  ('draft'::target_status,'pending_approval'::target_status), ('draft','scheduled'), ('draft','cancelled'),
  ('pending_approval','approved'), ('pending_approval','draft'), ('pending_approval','cancelled'),
  ('approved','scheduled'), ('approved','draft'), ('approved','cancelled'),
  ('scheduled','at_risk'), ('scheduled','awaiting_owner'), ('scheduled','publishing'), ('scheduled','draft'), ('scheduled','cancelled'),
  ('awaiting_owner','published'), ('awaiting_owner','scheduled'), ('awaiting_owner','draft'), ('awaiting_owner','cancelled'),
  ('at_risk','scheduled'), ('at_risk','draft'), ('at_risk','cancelled'),
  ('publishing','published'), ('publishing','platform_processing'), ('publishing','outcome_unknown'), ('publishing','scheduled'), ('publishing','failed'),
  ('platform_processing','published'), ('platform_processing','failed'), ('platform_processing','outcome_unknown'), ('platform_processing','scheduled'),
  ('outcome_unknown','published'), ('outcome_unknown','platform_processing'), ('outcome_unknown','scheduled'),
  ('failed','scheduled'), ('failed','cancelled')
$$;

create or replace function engine_get_account(p_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', s.id, 'workspaceId', s.workspace_id, 'workspaceName', w.name, 'platform', s.platform,
    'handle', coalesce(s.handle, s.platform_account_id), 'status', s.status, 'tokenExpiresAt', engine_ms(s.token_expires_at),
    'publishMode', s.publish_mode)
  from social_accounts s join workspaces w on w.id = s.workspace_id where s.id = p_id
$$;

-- Members may see which accounts are assisted (the column grant in 0001 lists readable columns one by one).
grant select (publish_mode) on social_accounts to authenticated;

-- Keep the derived post status in step with derivePostStatus in states.ts: waiting for the owner counts as in flight.
create or replace function engine_derive_post_status(s target_status[]) returns post_status
language plpgsql immutable set search_path = public as $$
declare
  live target_status[] := array(select x from unnest(s) x where x <> 'cancelled');
begin
  if cardinality(s) = 0 then return 'draft'; end if;
  if cardinality(live) = 0 then return 'cancelled'; end if;
  if live && array['publishing', 'awaiting_owner', 'outcome_unknown', 'platform_processing']::target_status[] then return 'publishing'; end if;
  if 'published' = any(live) then
    if live && array['scheduled', 'at_risk']::target_status[] then return 'publishing'; end if;
    if 'failed' = any(live) then return 'partially_published'; end if;
    if 'published' = all(live) then return 'published'; end if;
    return 'partially_published';
  end if;
  if 'failed' = any(live) then return 'failed'; end if;
  if live && array['scheduled', 'at_risk']::target_status[] then return 'scheduled'; end if;
  if 'approved' = any(live) then return 'approved'; end if;
  if 'pending_approval' = any(live) then return 'pending_approval'; end if;
  return 'draft';
end $$;
