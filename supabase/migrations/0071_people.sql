-- 0071: People to tag. Each business keeps a list of people, with each person's handle on each platform.
-- A post tags someone as @[Name]; when it goes out, the engine writes that person's handle for the account's platform
-- (or their plain name where they have none). engine_get_account hands the engine the list for that platform.
-- (0068 = x_video_size, 0069 = x_results, 0070 = trial_reels.)

create table people (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null check (length(name) between 1 and 60 and name !~ '[][\n\r]'),
  -- platform -> handle as the person would type it, cleaned by the app: {"x": "janedoe", "bluesky": "jane.bsky.social"}
  handles jsonb not null default '{}' check (jsonb_typeof(handles) = 'object'),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index people_one_name on people (workspace_id, lower(name));

alter table people enable row level security;
alter table people force row level security;
revoke all on people from anon, authenticated;
grant select on people to authenticated;
create policy member_read on people for select to authenticated using (is_member(workspace_id));

-- The platforms whose handles are kept (the ones where a handle in the words does something).
create function people_platforms() returns text[] language sql immutable as $$
  select array['x', 'instagram', 'threads', 'bluesky', 'tiktok', 'youtube', 'mastodon', 'telegram', 'reddit']
$$;

-- Adds a person (p_id null) or changes one. Owners, admins and editors (the people who write posts).
create function save_person(p_actor uuid, p_workspace_id uuid, p_id uuid, p_name text, p_handles jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_handles jsonb;
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if v_name = '' or length(v_name) > 60 or v_name ~ '[][\n\r]' then raise exception 'bad_name'; end if;
  if p_handles is null or jsonb_typeof(p_handles) <> 'object' then raise exception 'bad_handles'; end if;
  if exists (select 1 from jsonb_each(p_handles) e
             where e.key <> all (people_platforms()) or jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') > 100) then
    raise exception 'bad_handles';
  end if;
  select coalesce(jsonb_object_agg(e.key, trim(e.value #>> '{}')), '{}') into v_handles
    from jsonb_each(p_handles) e where trim(e.value #>> '{}') <> '';
  begin
    if p_id is null then
      insert into people (workspace_id, name, handles, created_by) values (p_workspace_id, v_name, v_handles, p_actor) returning id into v_id;
    else
      update people set name = v_name, handles = v_handles, updated_at = now()
        where id = p_id and workspace_id = p_workspace_id returning id into v_id;
      if v_id is null then raise exception 'unknown_person'; end if;
    end if;
  exception when unique_violation then raise exception 'person_exists';
  end;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'person.save', 'person', v_id, jsonb_build_object('name', v_name, 'handles', v_handles)
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;
revoke all on function save_person(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function save_person(uuid, uuid, uuid, text, jsonb) to service_role;

-- Removes a person. Posts that tag them keep @[Name]; it goes out as their plain name.
create function delete_person(p_actor uuid, p_workspace_id uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  delete from people where id = p_id and workspace_id = p_workspace_id;
  if not found then raise exception 'unknown_person'; end if;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'person.delete', 'person', p_id from workspaces w where w.id = p_workspace_id;
end $$;
revoke all on function delete_person(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function delete_person(uuid, uuid, uuid) to service_role;

-- Same as 0054 plus 'people': each person with a handle on this account's platform, as [{name, handle}].
create or replace function engine_get_account(p_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', s.id, 'workspaceId', s.workspace_id, 'workspaceName', w.name, 'platform', s.platform,
    'handle', coalesce(s.handle, s.platform_account_id), 'status', s.status, 'tokenExpiresAt', engine_ms(s.token_expires_at),
    'publishMode', s.publish_mode, 'captionMax', coalesce(s.caption_max, s.caption_max_detected),
    'people', coalesce((select jsonb_agg(jsonb_build_object('name', pe.name, 'handle', pe.handles ->> s.platform::text) order by pe.name)
                        from people pe where pe.workspace_id = s.workspace_id and coalesce(pe.handles ->> s.platform::text, '') <> ''), '[]'::jsonb))
  from social_accounts s join workspaces w on w.id = s.workspace_id where s.id = p_id
$$;

-- The words an attempt sends, with tagged people resolved, kept on the target as overrides.sentWords. After a lost
-- answer the engine searches the platform for exactly these, even if a handle changed since (else it would post twice).
create function engine_sent_words(p_id uuid, p_generation integer, p_words jsonb) returns boolean
language plpgsql as $$
begin
  if coalesce(jsonb_typeof(p_words), '') <> 'object' or coalesce(jsonb_typeof(p_words -> 'caption'), '') <> 'string' then
    raise exception 'engine_sent_words: words must have a caption';
  end if;
  update post_targets set overrides = coalesce(overrides, '{}'::jsonb) || jsonb_build_object('sentWords', p_words)
    where id = p_id and attempt_generation = p_generation and status = 'publishing';
  return found;
end $$;
revoke all on function engine_sent_words(uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function engine_sent_words(uuid, integer, jsonb) to service_role;

-- The API and connector check a post's length as each platform gets it, with tagged people as their handles.
create function api_people(p_key_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('name', pe.name, 'handles', pe.handles) order by pe.name)
                   from people pe where pe.workspace_id = k.workspace_id), '[]'::jsonb);
end $$;
revoke all on function api_people(uuid) from public, anon, authenticated;
grant execute on function api_people(uuid) to service_role;
