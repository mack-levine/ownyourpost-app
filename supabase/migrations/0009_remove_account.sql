-- Removing an account from a business (2026-10-31). Spec: docs/spec/data-model.md, account.disconnect.
-- The row stays (past posts, alerts and the audit log point at it), marked removed and revoked, so it
-- drops out of every list and can't be posted to. Adding the same handle again brings it back.

alter table social_accounts add column removed_at timestamptz;
grant select (removed_at) on social_accounts to authenticated;

-- The web app cancels the account's waiting posts through the engine first; this refuses if any are still
-- open (one may be going out right now), so nothing is left scheduled for an account that's gone.
create function remove_account(p_actor uuid, p_workspace_id uuid, p_account_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_before jsonb;
begin
  if coalesce(actor_role(p_actor, p_workspace_id)::text, '') not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  select to_jsonb(s) - 'token_ref' into v_before from social_accounts s
    where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if v_before is null then raise exception 'unknown_account'; end if;
  if exists (select 1 from post_targets where account_id = p_account_id
             and status not in ('published', 'failed', 'cancelled')) then
    raise exception 'has_open_posts';
  end if;
  update social_accounts set removed_at = now(), status = 'revoked' where id = p_account_id;
  update alerts set resolved_at = now() where account_id = p_account_id and resolved_at is null;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.remove', 'social_account', p_account_id, v_before
    from workspaces w where w.id = p_workspace_id;
end $$;

create or replace function add_assisted_account(p_actor uuid, p_workspace_id uuid, p_platform platform, p_handle text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_handle text := lower(regexp_replace(trim(coalesce(p_handle, '')), '^@', ''));
  v_id uuid;
begin
  if coalesce(actor_role(p_actor, p_workspace_id)::text, '') not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_handle !~ '^[a-z0-9_.-]{1,100}$' then raise exception 'bad_handle'; end if;
  if exists (select 1 from workspace_holds where workspace_id = p_workspace_id and p_platform = any(blocked_platforms)) then
    raise exception 'platform_blocked';
  end if;
  insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode)
    values (p_workspace_id, p_platform, v_handle, v_handle, 'business', null, 'assisted')
    on conflict (workspace_id, platform, platform_account_id) do update
      set removed_at = null, status = 'active', publish_mode = 'assisted'
      where social_accounts.removed_at is not null
    returning id into v_id;
  if v_id is null then raise exception 'exists'; end if;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.add_assisted', 'social_account', v_id,
      jsonb_build_object('platform', p_platform, 'handle', v_handle)
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;

revoke all on function remove_account(uuid, uuid, uuid) from public, anon, authenticated;

-- A removed account can't be picked in the composer (same as 0008 apart from 'removed_at is null').
create or replace function create_post(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_status target_status;
  v_post uuid;
  v_target uuid;
  v_blocked platform[];
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  v_status := case when p_scheduled_at is null then 'draft'
                   when v_role in ('owner', 'admin') then 'scheduled' else 'pending_approval' end;
  select blocked_platforms into v_blocked from workspace_holds where workspace_id = p_workspace_id;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    insert into post_targets (post_id, account_id, status, post_type, overrides, due_at)
      values (v_post, a.id, v_status, coalesce(t ->> 'postType', 'text'),
        case when t ->> 'caption' is null then '{}'::jsonb else jsonb_build_object('caption', t ->> 'caption') end,
        p_scheduled_at)
      returning id into v_target;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_target, null, v_status, 'created in the composer', 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.create', 'post', v_post,
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets))
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;
