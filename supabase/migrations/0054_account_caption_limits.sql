-- Per-account caption limits and threads.
-- caption_max: set by an owner or admin on the Accounts page (an X account with X Premium takes long posts).
-- caption_max_detected: read from the platform for this account (a Mastodon server's own limit).
-- The limit used is caption_max, then caption_max_detected, then the platform's default in the code.
-- A thread is stored on its target as overrides.parts (the words of each part, in order); while it goes out the
-- engine keeps overrides.threadPosted (each part's id and link) so a retry never sends a part twice.

alter table social_accounts
  add column caption_max integer check (caption_max between 1 and 100000),
  add column caption_max_detected integer check (caption_max_detected between 1 and 100000);
grant select (caption_max, caption_max_detected) on social_accounts to authenticated;

-- Owners and admins only. p_max null goes back to the platform's own limit.
create function set_account_caption_max(p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_max integer) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_before integer;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if p_max is not null and (p_max < 1 or p_max > 100000) then raise exception 'bad_limit'; end if;
  select caption_max into v_before from social_accounts
    where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  update social_accounts set caption_max = p_max where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.caption_max', 'social_account', p_account_id,
      jsonb_build_object('caption_max', v_before), jsonb_build_object('caption_max', p_max)
    from workspaces w where w.id = p_workspace_id;
end $$;
revoke all on function set_account_caption_max(uuid, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function set_account_caption_max(uuid, uuid, uuid, integer) to service_role;

-- What the platform says this account allows. Called by the server after a sign-in; null clears it.
create function set_account_caption_detected(p_account_id uuid, p_max integer) returns void
language sql security definer set search_path = public as $$
  update social_accounts set caption_max_detected = case when p_max between 1 and 100000 then p_max end where id = p_account_id
$$;
revoke all on function set_account_caption_detected(uuid, integer) from public, anon, authenticated;
grant execute on function set_account_caption_detected(uuid, integer) to service_role;

-- Sets or clears the thread on each target of a post, after create_post or revise_post saved it. p_parts maps an
-- account id to its parts; a target whose account is not in it goes back to one post. Only before anything went out.
create function set_thread_parts(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_parts jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  t record;
  v_parts jsonb;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(coalesce(p_parts, '{}'::jsonb)) <> 'object' then raise exception 'bad_parts'; end if;
  if not exists (select 1 from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null) then
    raise exception 'unknown_post';
  end if;
  for t in
    select pt.id, pt.account_id, pt.status, pt.overrides, a.platform from post_targets pt join social_accounts a on a.id = pt.account_id
    where pt.post_id = p_post_id and pt.status <> 'cancelled' for update of pt
  loop
    v_parts := coalesce(p_parts, '{}'::jsonb) -> t.account_id::text;
    if v_parts is null and not (t.overrides ? 'parts') then continue; end if;
    if t.status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk')
       or jsonb_array_length(coalesce(t.overrides -> 'threadPosted', '[]'::jsonb)) > 0 then
      raise exception 'post_in_flight';
    end if;
    if v_parts is not null then
      if t.platform not in ('x', 'bluesky', 'threads', 'mastodon') then raise exception 'thread_unsupported'; end if;
      if jsonb_typeof(v_parts) <> 'array' or jsonb_array_length(v_parts) not between 2 and 25
         or exists (select 1 from jsonb_array_elements(v_parts) e where jsonb_typeof(e) <> 'string' or btrim(e #>> '{}') = '' or length(e #>> '{}') > 100000) then
        raise exception 'bad_parts';
      end if;
      update post_targets set overrides = coalesce(overrides, '{}'::jsonb) || jsonb_build_object('parts', v_parts) where id = t.id;
    else
      update post_targets set overrides = overrides - 'parts' where id = t.id;
    end if;
  end loop;
end $$;
revoke all on function set_thread_parts(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function set_thread_parts(uuid, uuid, uuid, jsonb) to service_role;

-- The composer saves a post and its threads in one step, so nothing can send or approve the post without them.
create function create_post_with_threads(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb,
  p_media uuid[], p_child_ok boolean, p_parts jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := create_post(p_actor, p_workspace_id, p_caption, p_scheduled_at, p_tz, p_targets, coalesce(p_media, '{}'), p_child_ok, false);
begin
  perform set_thread_parts(p_actor, p_workspace_id, v_id, p_parts);
  return v_id;
end $$;
revoke all on function create_post_with_threads(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, jsonb) from public, anon, authenticated;
grant execute on function create_post_with_threads(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, jsonb) to service_role;

create function revise_post_with_threads(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_caption text, p_scheduled_at timestamptz,
  p_targets jsonb, p_media uuid[], p_child_ok boolean, p_parts jsonb
) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform revise_post(p_actor, p_workspace_id, p_post_id, p_caption, p_scheduled_at, p_targets, coalesce(p_media, '{}'), p_child_ok);
  perform set_thread_parts(p_actor, p_workspace_id, p_post_id, p_parts);
end $$;
revoke all on function revise_post_with_threads(uuid, uuid, uuid, text, timestamptz, jsonb, uuid[], boolean, jsonb) from public, anon, authenticated;
grant execute on function revise_post_with_threads(uuid, uuid, uuid, text, timestamptz, jsonb, uuid[], boolean, jsonb) to service_role;

-- The engine records each part of a thread as it goes out, while its attempt is still the live one.
create function engine_thread_progress(p_id uuid, p_generation integer, p_posted jsonb) returns boolean
language plpgsql as $$
begin
  if jsonb_typeof(p_posted) <> 'array' then raise exception 'engine_thread_progress: posted must be an array'; end if;
  update post_targets set overrides = coalesce(overrides, '{}'::jsonb) || jsonb_build_object('threadPosted', p_posted)
    where id = p_id and attempt_generation = p_generation and status in ('publishing', 'outcome_unknown');
  return found;
end $$;
revoke all on function engine_thread_progress(uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function engine_thread_progress(uuid, integer, jsonb) to service_role;

-- The account's own limit travels with it into the engine. Same as 0007 plus captionMax.
create or replace function engine_get_account(p_id uuid) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', s.id, 'workspaceId', s.workspace_id, 'workspaceName', w.name, 'platform', s.platform,
    'handle', coalesce(s.handle, s.platform_account_id), 'status', s.status, 'tokenExpiresAt', engine_ms(s.token_expires_at),
    'publishMode', s.publish_mode, 'captionMax', coalesce(s.caption_max, s.caption_max_detected))
  from social_accounts s join workspaces w on w.id = s.workspace_id where s.id = p_id
$$;

-- The API checks a post against each account's own limit too. Same as 0049 plus captionMax.
create or replace function api_list_accounts(p_key_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'business', w.name, 'platform', a.platform, 'handle', a.handle, 'name', a.display_name,
      'postedBy', case when a.publish_mode = 'auto' then 'sentstamp' else 'by_hand' end,
      'needsReconnect', a.status in ('needs_reauth', 'revoked'),
      'captionMax', coalesce(a.caption_max, a.caption_max_detected)
    ) order by a.platform, a.handle)
    from social_accounts a join workspaces w on w.id = a.workspace_id
    where a.workspace_id = k.workspace_id and a.removed_at is null), '[]'::jsonb);
end $$;
