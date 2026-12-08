-- Migration 0026 (2026-11-12): three rules for posts scheduled inside a platform's own app, from review.
--
-- 1. A post with an account scheduled in another app cannot be edited or moved in SentStamp. Its words,
--    photos and time are a copy of what sits in that app; changing them here would make SentStamp and the
--    feed show something the app will not post. update_post (which reschedule_post calls) and revise_post
--    refuse it with 'scheduled_in_app'. To change it, change it in the app; to post something else here,
--    use it as a new post.
-- 2. mark_scheduled_in_app accepts only an account that is still waiting (draft, approval, scheduled, your
--    turn, needs a look). It used to accept one that was already cancelled, which would have relabelled a
--    plain cancellation as a planned post.
--    decide_post also refuses to send such a post back for changes (it would clear the post's time, and the
--    changes could not be made here anyway); the approver can approve it or cancel an account instead.
-- 3. clear_scheduled_in_app takes the label off, for a post that was cancelled or changed in that app. The
--    row stays cancelled and drops off the calendars and the feed.
do $do$
declare
  d text;
  fn text;
  gate_a constant text := 'raise exception ''post_in_flight'';
  end if;';
  gate_b constant text := 'raise exception ''post_in_flight'';
  end if;
  if exists (select 1 from post_targets where post_id = p_post_id and status = ''cancelled'' and scheduled_in_app is not null) then
    raise exception ''scheduled_in_app'';
  end if;';
  back_a constant text := 'if n = 0 then raise exception ''nothing_waiting''; end if;';
  back_b constant text := 'if n = 0 then raise exception ''nothing_waiting''; end if;
  if not p_approve and exists (select 1 from post_targets where post_id = p_post_id and status = ''cancelled'' and scheduled_in_app is not null) then
    raise exception ''scheduled_in_app'';
  end if;';
begin
  foreach fn in array array[
    'public.update_post(uuid,uuid,uuid,text,timestamptz)',
    'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, gate_a, ''))) / length(gate_a) <> 1 then
      raise exception '% is not as migration 0020 left it', fn;
    end if;
    execute replace(d, gate_a, gate_b);
  end loop;

  fn := 'public.decide_post(uuid,uuid,uuid,integer,boolean,text)';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, back_a, ''))) / length(back_a) <> 1 then
    raise exception '% is not as migration 0012 left it', fn;
  end if;
  execute replace(d, back_a, back_b);
end $do$;

create or replace function mark_scheduled_in_app(p_actor uuid, p_target uuid, p_app text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_post posts;
  v_mode text;
  v_role member_role;
  v_status target_status;
begin
  if coalesce(trim(p_app), '') = '' or length(trim(p_app)) > 60 then raise exception 'bad_app'; end if;
  select a.publish_mode::text into v_mode from post_targets t join social_accounts a on a.id = t.account_id
   where t.id = p_target for share of a;
  if not found then raise exception 'unknown_target'; end if;
  select p.* into v_post from post_targets t join posts p on p.id = t.post_id where t.id = p_target for update of p;
  v_role := actor_role(p_actor, v_post.workspace_id);
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if v_post.deleted_at is not null then raise exception 'post_deleted'; end if;
  if v_post.scheduled_at is null then raise exception 'post_has_no_time'; end if;
  if v_mode is distinct from 'assisted' then raise exception 'not_a_reminder_account'; end if;
  -- Account, then post, then target: the same order as before, so this cannot deadlock with removals.
  select status into v_status from post_targets where id = p_target for update;
  if v_status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk') then
    raise exception 'not_waiting';
  end if;
  if not move_target(p_target, 'cancelled', '{}'::jsonb,
                     format('replaced by a copy in %s''s own scheduler; it posts by itself, no reminder needed', trim(p_app)), p_actor) then
    return false;
  end if;
  update post_targets set scheduled_in_app = trim(p_app) where id = p_target;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, v_post.workspace_id, 'user', p_actor, 'target.scheduled_in_app', 'post_target', p_target,
      jsonb_build_object('app', trim(p_app), 'post_id', v_post.id)
    from workspaces w where w.id = v_post.workspace_id;
  return true;
end $$;

revoke all on function mark_scheduled_in_app(uuid, uuid, text) from public, anon, authenticated;
grant execute on function mark_scheduled_in_app(uuid, uuid, text) to service_role;

create function clear_scheduled_in_app(p_actor uuid, p_workspace_id uuid, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_app text;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select t.scheduled_in_app into v_app from post_targets t join posts p on p.id = t.post_id
   where t.id = p_target and p.workspace_id = p_workspace_id for update of t;
  if v_app is null then raise exception 'not_in_app'; end if;
  update post_targets set scheduled_in_app = null where id = p_target;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before)
    select w.org_id, p_workspace_id, 'user', p_actor, 'target.scheduled_in_app_cleared', 'post_target', p_target,
      jsonb_build_object('app', v_app)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function clear_scheduled_in_app(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function clear_scheduled_in_app(uuid, uuid, uuid) to service_role;
