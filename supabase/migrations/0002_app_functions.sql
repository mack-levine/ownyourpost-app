-- App write paths that must be atomic. Service role only: the web app checks permission in
-- lib/permissions.ts first, and each function re-checks the actor's role here.

create function create_workspace(
  p_user_id uuid, p_org_id uuid, p_org_name text, p_name text, p_timezone text, p_website text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid := p_org_id;
  v_ws uuid;
begin
  if v_org is null then
    if coalesce(trim(p_org_name), '') = '' then raise exception 'org_name_required'; end if;
    insert into organizations (name) values (trim(p_org_name)) returning id into v_org;
    insert into org_owners (user_id, org_id) values (p_user_id, v_org);
    insert into audit_log (org_id, actor_kind, actor_id, action, subject_type, subject_id, after)
      values (v_org, 'user', p_user_id, 'organization.create', 'organization', v_org, jsonb_build_object('name', trim(p_org_name)));
  elsif not exists (select 1 from org_owners where org_id = v_org and user_id = p_user_id) then
    raise exception 'not_org_owner';
  end if;

  insert into workspaces (org_id, name, timezone, website_url)
    values (v_org, trim(p_name), p_timezone, nullif(trim(p_website), ''))
    returning id into v_ws;
  -- Every org owner owns every workspace in the org.
  insert into memberships (user_id, workspace_id, role)
    select user_id, v_ws, 'owner' from org_owners where org_id = v_org;
  insert into workspace_holds (workspace_id, updated_by) values (v_ws, p_user_id);
  insert into brand_profiles (workspace_id) values (v_ws);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    values (v_org, v_ws, 'user', p_user_id, 'workspace.create', 'workspace', v_ws,
            jsonb_build_object('name', trim(p_name), 'timezone', p_timezone));
  return v_ws;
end $$;

create function actor_role(p_actor uuid, p_workspace_id uuid) returns member_role
language sql stable security definer set search_path = public as $$
  select role from memberships where user_id = p_actor and workspace_id = p_workspace_id;
$$;

create function set_workspace_holds(
  p_actor uuid, p_workspace_id uuid, p_blocked_platforms platform[],
  p_require_child_consent boolean, p_require_owner_approval_for_changes boolean, p_lock_account_names boolean
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_before jsonb;
  v_org uuid;
begin
  if actor_role(p_actor, p_workspace_id) is distinct from 'owner' then raise exception 'not_owner'; end if;
  select to_jsonb(h) into v_before from workspace_holds h where workspace_id = p_workspace_id for update;
  select org_id into v_org from workspaces where id = p_workspace_id;
  update workspace_holds set
    blocked_platforms = coalesce(p_blocked_platforms, '{}'),
    require_child_consent = p_require_child_consent,
    require_owner_approval_for_changes = p_require_owner_approval_for_changes,
    lock_account_names = p_lock_account_names,
    updated_by = p_actor, updated_at = now()
  where workspace_id = p_workspace_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select v_org, p_workspace_id, 'user', p_actor, 'holds.update', 'workspace', p_workspace_id, v_before, to_jsonb(h)
    from workspace_holds h where workspace_id = p_workspace_id;
end $$;

create function list_members(p_workspace_id uuid)
returns table (user_id uuid, email text, role member_role)
language sql stable security definer set search_path = public as $$
  select m.user_id, u.email::text, m.role
  from memberships m join auth.users u on u.id = m.user_id
  where m.workspace_id = p_workspace_id
  order by m.role, u.email;
$$;

create function find_user_id_by_email(p_email text) returns uuid
language sql stable security definer set search_path = public as $$
  select id from auth.users where lower(email) = lower(trim(p_email)) limit 1;
$$;

create function guard_last_owner(p_workspace_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from memberships where workspace_id = p_workspace_id and user_id = p_user_id and role = 'owner')
     and (select count(*) from memberships where workspace_id = p_workspace_id and role = 'owner') <= 1 then
    raise exception 'last_owner';
  end if;
end $$;

create function set_member_role(p_actor uuid, p_workspace_id uuid, p_user_id uuid, p_role member_role) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor member_role := actor_role(p_actor, p_workspace_id);
  v_before member_role;
begin
  if v_actor is null or v_actor not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_actor = 'admin' and p_role in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  select role into v_before from memberships where workspace_id = p_workspace_id and user_id = p_user_id for update;
  if v_actor = 'admin' and v_before in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_before = 'owner' and p_role <> 'owner' then perform guard_last_owner(p_workspace_id, p_user_id); end if;
  insert into memberships (user_id, workspace_id, role) values (p_user_id, p_workspace_id, p_role)
    on conflict (user_id, workspace_id) do update set role = excluded.role;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'member.set_role', 'user', p_user_id,
           case when v_before is null then null else jsonb_build_object('role', v_before) end,
           jsonb_build_object('role', p_role)
    from workspaces w where w.id = p_workspace_id;
end $$;

create function remove_member(p_actor uuid, p_workspace_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor member_role := actor_role(p_actor, p_workspace_id);
  v_before member_role;
begin
  if v_actor is null or v_actor not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  select role into v_before from memberships where workspace_id = p_workspace_id and user_id = p_user_id for update;
  if v_before is null then return; end if;
  if v_actor = 'admin' and v_before in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  perform guard_last_owner(p_workspace_id, p_user_id);
  delete from memberships where workspace_id = p_workspace_id and user_id = p_user_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before)
    select w.org_id, p_workspace_id, 'user', p_actor, 'member.remove', 'user', p_user_id, jsonb_build_object('role', v_before)
    from workspaces w where w.id = p_workspace_id;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'create_workspace(uuid,uuid,text,text,text,text)',
    'actor_role(uuid,uuid)',
    'set_workspace_holds(uuid,uuid,platform[],boolean,boolean,boolean)',
    'list_members(uuid)',
    'find_user_id_by_email(text)',
    'guard_last_owner(uuid,uuid)',
    'set_member_role(uuid,uuid,uuid,member_role)',
    'remove_member(uuid,uuid,uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
