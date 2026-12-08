-- Edit and reschedule a post, approve an editor's post, change a business's name and time zone, and one
-- follow-up reminder for a post still waiting on its owner (2026-11-09).
-- Like 0002 and 0008, the web app calls these with the service role and passes the signed-in user as p_actor.

-- ---------- "Every change waits for the owner" becomes real ----------
-- workspace_holds.require_owner_approval_for_changes was stored but never enforced. With it on, only the
-- owner schedules or approves directly; an admin's posts wait like an editor's, and only the owner adds accounts.
create function owner_must_approve(p_workspace_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select require_owner_approval_for_changes from workspace_holds where workspace_id = p_workspace_id), false);
$$;

-- May this role put a post on the schedule without anyone else's yes?
create function schedules_directly(p_role member_role, p_workspace_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_role = 'owner' or (p_role = 'admin' and not owner_must_approve(p_workspace_id));
$$;

-- Moves one target to p_to through the allowed transitions (states.ts), logging each step.
-- p_patch is applied with the last step. Returns false when another change got there first.
create function move_target(p_target uuid, p_to target_status, p_patch jsonb, p_reason text, p_actor uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  cur post_targets;
  v_via target_status;
begin
  select * into cur from post_targets where id = p_target for update;
  if not found then return false; end if;
  if cur.status = 'awaiting_owner' and p_to <> 'awaiting_owner' then
    perform engine_resolve_alerts(jsonb_build_object('targetId', p_target));   -- no longer "your turn"
  end if;
  if cur.status = p_to then
    return engine_update_target(p_target, jsonb_build_object('status', cur.status), null, p_patch, p_reason, 'user', p_actor) is not null;
  end if;
  if not exists (select 1 from engine_transitions() x where x.from_status = cur.status and x.to_status = p_to) then
    v_via := case when p_to = 'scheduled' and cur.status = 'pending_approval' then 'approved'::target_status
                  when p_to = 'pending_approval' then 'draft'::target_status end;
    if v_via is null then raise exception 'post_in_flight'; end if;
    if engine_update_target(p_target, jsonb_build_object('status', cur.status), v_via, '{}'::jsonb, p_reason, 'user', p_actor) is null then
      return false;
    end if;
    cur.status := v_via;
  end if;
  return engine_update_target(p_target, jsonb_build_object('status', cur.status), p_to, p_patch, p_reason, 'user', p_actor) is not null;
end $$;

-- ---------- Edit a post that has not gone out ----------
-- Changes the caption and/or the time. A null time moves it to drafts; a time schedules it (or sends it
-- for approval, for people who can't schedule directly). When only the caption changes on a post the
-- caller may schedule directly, every account keeps its state, so a post that is "your turn" stays that way.
create function update_post(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_caption text, p_scheduled_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  v_direct boolean;
  v_to target_status;
  v_same_time boolean;
  v_patch jsonb;
  t post_targets;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_post'; end if;
  if coalesce(trim(p_caption), '') = '' then raise exception 'empty_caption'; end if;
  if not exists (select 1 from post_targets where post_id = p_post_id and status <> 'cancelled') then raise exception 'post_cancelled'; end if;
  if exists (select 1 from post_targets where post_id = p_post_id
             and status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'cancelled')) then
    raise exception 'post_in_flight';
  end if;

  v_direct := schedules_directly(v_role, p_workspace_id);
  v_same_time := p_scheduled_at is not distinct from v_post.scheduled_at;
  -- A past time is fine only when nothing moves: the caller schedules directly, kept the time, and every
  -- account is already scheduled or waiting on its owner.
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute'
     and not (v_direct and v_same_time and not exists (
       select 1 from post_targets where post_id = p_post_id and status not in ('scheduled', 'awaiting_owner', 'cancelled'))) then
    raise exception 'time_in_past';
  end if;
  v_to := case when p_scheduled_at is null then 'draft'
               when v_direct then 'scheduled' else 'pending_approval' end;

  update posts set base_caption = trim(p_caption), scheduled_at = p_scheduled_at,
    content_version = content_version + 1, updated_at = engine_now()
    where id = p_post_id;

  for t in select * from post_targets where post_id = p_post_id and status <> 'cancelled' loop
    -- A direct scheduler changing only the words leaves each account where it is.
    continue when v_direct and v_same_time and t.status in ('scheduled', 'awaiting_owner');
    v_patch := case when v_same_time and t.status = v_to then '{}'::jsonb
      else jsonb_build_object('dueAt', engine_ms(p_scheduled_at), 'generation', t.attempt_generation + 1,
        'preflightAt', null, 'alertedAt', null, 'jobDueAt', null, 'leaseUntil', null, 'claimToken', null) end;
    if not move_target(t.id, v_to, v_patch,
         case when v_to = 'draft' then 'moved to drafts' when v_same_time then 'edited' else 'rescheduled' end, p_actor) then
      raise exception 'post_changed';
    end if;
  end loop;

  perform engine_refresh_post_status(p_post_id);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.update', 'post', p_post_id,
      jsonb_build_object('scheduled_at', v_post.scheduled_at, 'caption_chars', length(v_post.base_caption)),
      jsonb_build_object('scheduled_at', p_scheduled_at, 'caption_chars', length(trim(p_caption)), 'status', v_to)
    from workspaces w where w.id = p_workspace_id;
end $$;

-- ---------- Approve, or send back, a post waiting for approval ----------
-- p_approve true: every waiting account is scheduled at the post's time. False: back to drafts with no
-- time, and the comment for its author. p_version is the version the decider was looking at: if the post
-- was edited since, nothing happens, so nobody approves words they haven't read.
create function decide_post(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_version integer, p_approve boolean, p_comment text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  t post_targets;
  n int := 0;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'approver') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_post'; end if;
  if p_version is distinct from v_post.content_version then raise exception 'post_changed'; end if;
  if p_approve and (v_post.scheduled_at is null or v_post.scheduled_at < engine_now() - interval '1 minute') then
    raise exception 'time_in_past';
  end if;

  for t in select * from post_targets where post_id = p_post_id and status = 'pending_approval' loop
    if not move_target(t.id, case when p_approve then 'scheduled'::target_status else 'draft'::target_status end,
         case when p_approve then jsonb_build_object('dueAt', engine_ms(v_post.scheduled_at), 'preflightAt', null, 'alertedAt', null, 'jobDueAt', null)
              else jsonb_build_object('dueAt', null) end,
         case when p_approve then 'approved' else 'sent back for changes' end, p_actor) then
      raise exception 'post_changed';
    end if;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'nothing_waiting'; end if;
  -- A draft has no time (the calendar files it under Drafts); its author picks one when it is ready again.
  if not p_approve then update posts set scheduled_at = null, updated_at = engine_now() where id = p_post_id; end if;

  insert into approvals (workspace_id, subject_type, subject_id, content_version, decision, decided_by, decided_via, comment, decided_at)
    values (p_workspace_id, 'post', p_post_id, v_post.content_version, case when p_approve then 'approved' else 'changes_requested' end,
      p_actor, 'app', nullif(trim(coalesce(p_comment, '')), ''), engine_now());
  perform engine_refresh_post_status(p_post_id);
end $$;

-- ---------- create_post and add_assisted_account respect the owner-approval rule ----------
-- Same as 0011 apart from schedules_directly().
create or replace function create_post(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb,
  p_media uuid[] default '{}', p_child_ok boolean default false
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_status target_status;
  v_post uuid;
  v_target uuid;
  v_blocked platform[];
  v_child boolean;
  v_media uuid[] := coalesce(p_media, '{}');
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  if cardinality(v_media) > 10 then raise exception 'too_many_photos'; end if;
  if cardinality(v_media) <> (select count(distinct m) from unnest(v_media) m)
     or cardinality(v_media) <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  select blocked_platforms, require_child_consent into v_blocked, v_child from workspace_holds where workspace_id = p_workspace_id;
  if cardinality(v_media) > 0 and coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;
  v_status := case when p_scheduled_at is null then 'draft'
                   when schedules_directly(v_role, p_workspace_id) then 'scheduled' else 'pending_approval' end;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  insert into post_media (post_id, asset_id, position)
    select v_post, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);
  if cardinality(v_media) > 0 and coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    if cardinality(v_media) > 0 and a.publish_mode <> 'assisted' then raise exception 'photos_hand_posted_only'; end if;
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
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets), 'photos', cardinality(v_media),
        'child_ok', case when cardinality(v_media) > 0 and coalesce(v_child, false) then true end)
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

-- Same as 0009 apart from the owner-approval rule.
create or replace function add_assisted_account(p_actor uuid, p_workspace_id uuid, p_platform platform, p_handle text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_handle text := lower(regexp_replace(trim(coalesce(p_handle, '')), '^@', ''));
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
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

-- ---------- Business name and time zone ----------
-- Posts keep their exact moment; only how times are shown changes.
create function update_workspace(p_actor uuid, p_workspace_id uuid, p_name text, p_timezone text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_before jsonb;
begin
  if actor_role(p_actor, p_workspace_id) is distinct from 'owner' then raise exception 'not_owner'; end if;
  if coalesce(trim(p_name), '') = '' or length(trim(p_name)) > 80 then raise exception 'bad_name'; end if;
  if p_timezone is null or not exists (select 1 from pg_timezone_names where name = p_timezone) then raise exception 'bad_timezone'; end if;
  select jsonb_build_object('name', name, 'timezone', timezone) into v_before from workspaces where id = p_workspace_id for update;
  update workspaces set name = trim(p_name), timezone = p_timezone where id = p_workspace_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'workspace.update', 'workspace', p_workspace_id, v_before,
      jsonb_build_object('name', w.name, 'timezone', w.timezone)
    from workspaces w where w.id = p_workspace_id;
end $$;

-- ---------- One follow-up reminder ----------
-- A "time to post" alert still open three hours after its first push gets one more, and only between
-- 8 a.m. and 9 p.m. in the business's time zone; one that comes due overnight waits for morning.
alter table alerts add column reminded_at timestamptz;

create function engine_reminder_due(a alerts) returns boolean
language sql stable set search_path = public as $$
  select a.code = 'assisted.your_turn' and a.resolved_at is null and a.reminded_at is null
    and a.notified_at is not null and a.notified_at <= engine_now() - interval '3 hours'
    and (select extract(hour from engine_now() at time zone w.timezone) between 8 and 20 from workspaces w where w.id = a.workspace_id);
$$;

-- Claims every reminder that is due (so overlapping calls can't send one twice) and returns the alerts.
create function engine_claim_reminders() returns setof alerts
language sql security definer set search_path = public as $$
  update alerts a set reminded_at = engine_now() where engine_reminder_due(a) returning a.*;
$$;

-- Same as 0010, and also wakes the app when a follow-up reminder is due.
create or replace function engine_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text;
  v_app text;
begin
  perform engine_hand_due_to_owner();

  select value into v_app from engine_config where key = 'app_url';
  if v_app is not null and exists (
    select 1 from alerts a where a.resolved_at is null
      and ((a.notified_at is null and (a.severity = 'red' or a.code = 'assisted.your_turn')) or engine_reminder_due(a))
  ) then
    perform net.http_post(url := v_app || '/api/notify', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json'));
  end if;

  if not engine_sweep_needed() then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'trigger_secret_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url := 'https://api.trigger.dev/api/v1/tasks/publish-sweeper/trigger',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object('payload', '{}'::jsonb,
      'options', jsonb_build_object('idempotencyKey', 'sweep-' || to_char(engine_now(), 'YYYYMMDDHH24MI')))
  );
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'owner_must_approve(uuid)', 'schedules_directly(member_role,uuid)', 'move_target(uuid,target_status,jsonb,text,uuid)',
    'update_post(uuid,uuid,uuid,text,timestamptz)', 'decide_post(uuid,uuid,uuid,integer,boolean,text)',
    'update_workspace(uuid,uuid,text,text)', 'engine_reminder_due(alerts)', 'engine_claim_reminders()']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
