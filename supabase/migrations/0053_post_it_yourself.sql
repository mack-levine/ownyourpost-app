-- "Post it yourself" on any account (2026-12-14). One tap opens the platform with the words ready; this
-- function makes the account's post "your turn" first, so nothing else sends it. On an account Own Your Post
-- posts to by itself, that is what stops the automatic send. The web app calls it with the service role and
-- passes the signed-in user as p_actor, like the functions in 0012.
--
-- No double post: the row is locked and every step is a compare-and-set on its status and attempt
-- generation. If the publishing job claimed it first (scheduled -> publishing), this refuses with
-- post_in_flight. If this goes first, the job's claim finds the account's post no longer scheduled and stops.
-- The generation is bumped, so any job already queued for the old one is stale.
--
-- A post waiting for approval can't be handed off, and a draft only by someone who may schedule without
-- approval.
--
-- The choice sticks (by_hand_at). Moving the post to a new time, by any route (edit, reschedule, the API),
-- puts it back on the schedule, but at its time the owner gets a "your turn" reminder as on a hand-posted
-- account: the scheduler hands it over, the publisher hands it over, and a guard on the row refuses any
-- send. Only resume_auto_target ("Post automatically again" on the post page) turns sending back on.
alter table post_targets add column by_hand_at timestamptz;

-- The engine reads targets through this view; byHand tells it to hand the post over, never send it.
create or replace view engine_targets with (security_invoker = true) as
select
  pt.id, pt.post_id, p.workspace_id, pt.account_id, pt.status,
  coalesce(pt.overrides ->> 'caption', p.base_caption) as caption,
  pt.post_type, pt.overrides, pt.disclosure, pt.media,
  engine_ms(p.scheduled_at) as scheduled_at,
  engine_ms(coalesce(pt.due_at, p.scheduled_at)) as due_at,
  pt.scheduled_by, pt.time_sensitive, pt.priority,
  pt.attempt_generation as generation, pt.attempt_count, pt.failures, pt.rerenders,
  engine_ms(pt.first_attempt_at) as first_attempt_at, engine_ms(pt.attempt_started_at) as attempt_started_at,
  engine_ms(pt.retry_deadline) as retry_deadline, engine_ms(pt.lease_until) as lease_until, pt.claim_token,
  engine_ms(pt.next_check_at) as next_check_at, engine_ms(pt.check_deadline) as check_deadline, pt.poll_count,
  pt.platform_post_id, pt.permalink, pt.confirmation, engine_ms(pt.published_at) as published_at,
  case when pt.last_error_code is null then null else jsonb_build_object(
    'class', pt.last_error_class, 'code', pt.last_error_code, 'message', pt.last_error_message,
    'action', pt.last_error_action, 'affectsAccount', pt.last_error_affects_account) end as last_error,
  engine_ms(pt.alerted_at) as alerted_at, engine_ms(pt.preflight_at) as preflight_at, pt.quota_moves,
  pt.job_seq, engine_ms(pt.job_due_at) as job_due_at, pt.job_run_id,
  pt.by_hand_at is not null as by_hand
from post_targets pt join posts p on p.id = pt.post_id;
revoke all on engine_targets from anon, authenticated;

-- Last line of defence, whatever code asks (an older engine build, a retry): a handed-off post never starts sending.
create function post_targets_by_hand_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'publishing' and old.status <> 'publishing' and old.by_hand_at is not null then return null; end if;
  return new;
end $$;
create trigger post_targets_by_hand_guard before update of status on post_targets
  for each row execute function post_targets_by_hand_guard();

-- Same as 0010, plus handed-off posts on accounts Own Your Post posts to itself.
create or replace function engine_hand_due_to_owner() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n int := 0;
begin
  for r in
    select pt.id, pt.attempt_generation as gen, s.id as account_id, platform_label(s.platform) as label,
           coalesce(s.handle, s.platform_account_id) as handle, w.id as workspace_id, w.name as ws
    from post_targets pt
      join posts p on p.id = pt.post_id
      join social_accounts s on s.id = pt.account_id
      join workspaces w on w.id = p.workspace_id
    where pt.status = 'scheduled' and (s.publish_mode = 'assisted' or pt.by_hand_at is not null)
      and s.status = 'active' and s.removed_at is null
      and coalesce(pt.due_at, p.scheduled_at) <= engine_now()
    order by coalesce(pt.due_at, p.scheduled_at)
    limit 200
  loop
    if engine_update_target(r.id, jsonb_build_object('status', 'scheduled', 'generation', r.gen), 'awaiting_owner',
         jsonb_build_object('leaseUntil', null, 'claimToken', null, 'alertedAt', null),
         'the owner posts this one by hand', 'system', null) is null then
      continue;   -- the engine or another run got there first
    end if;
    perform engine_open_alert(jsonb_build_object(
      'workspaceId', r.workspace_id, 'accountId', r.account_id, 'targetId', r.id, 'dedupeKey', 'turn:' || r.id,
      'severity', 'amber', 'code', 'assisted.your_turn',
      'message', format('Time to post on %s''s %s account @%s. The caption is ready to copy.', r.ws, r.label, r.handle),
      'action', format('Open %s, post it, then press Mark as posted.', r.label)));
    perform engine_update_target(r.id, jsonb_build_object('status', 'awaiting_owner', 'generation', r.gen), null,
      jsonb_build_object('alertedAt', engine_now_ms()), 'owner reminded', 'system', null);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function engine_hand_due_to_owner() from public, anon, authenticated;

create function hand_off_target(p_actor uuid, p_workspace_id uuid, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  cur post_targets;
  v_post posts;
  v_now timestamptz := engine_now();
  v_steps target_status[];
  v_last target_status;
  v_status target_status;
  s target_status;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select pt.* into cur from post_targets pt join posts p on p.id = pt.post_id
    where pt.id = p_target and p.workspace_id = p_workspace_id and p.deleted_at is null
    for update of pt;
  if not found then raise exception 'unknown_target'; end if;
  if cur.status = 'awaiting_owner' then   -- already the owner's turn
    update post_targets set by_hand_at = coalesce(by_hand_at, v_now) where id = p_target;
    return;
  end if;
  if cur.status = 'pending_approval' or (cur.status = 'draft' and not schedules_directly(v_role, p_workspace_id)) then
    raise exception 'needs_approval';
  end if;
  if cur.scheduled_in_app is not null then raise exception 'scheduled_in_app'; end if;
  v_steps := case cur.status
    when 'scheduled' then array['awaiting_owner']
    when 'draft' then array['scheduled', 'awaiting_owner']
    when 'approved' then array['scheduled', 'awaiting_owner']
    when 'at_risk' then array['scheduled', 'awaiting_owner'] end::target_status[];
  if v_steps is null then
    raise exception '%', case cur.status when 'published' then 'already_posted' when 'cancelled' then 'post_cancelled' else 'post_in_flight' end;
  end if;

  select * into v_post from posts where id = cur.post_id;
  -- Same rule as 0040: words with a "[Fill in: ...]" blank never go out.
  if coalesce(cur.overrides ->> 'caption', v_post.base_caption) ~* '\[\s*fill in\s*:' then raise exception 'has_blanks'; end if;
  v_last := v_steps[cardinality(v_steps)];
  v_status := cur.status;
  foreach s in array v_steps loop
    if engine_update_target(p_target, jsonb_build_object('status', v_status, 'generation', cur.attempt_generation), s,
         case when s = v_last
           then jsonb_build_object('dueAt', engine_ms(coalesce(cur.due_at, v_post.scheduled_at, v_now)),
             'generation', cur.attempt_generation + 1, 'leaseUntil', null, 'claimToken', null, 'jobDueAt', null,
             'preflightAt', null, 'lastError', null, 'alertedAt', engine_ms(v_now))
           else '{}'::jsonb end,
         'the owner chose to post it by hand', 'user', p_actor) is null then
      raise exception 'post_changed';
    end if;
    v_status := s;
  end loop;
  update post_targets set by_hand_at = coalesce(by_hand_at, v_now) where id = p_target;
  perform engine_resolve_alerts(jsonb_build_object('targetId', p_target));
  -- A draft had no time; posting it now gives it one, so it shows on the calendar.
  update posts set scheduled_at = v_now, updated_at = v_now where id = cur.post_id and scheduled_at is null;
end $$;

revoke all on function hand_off_target(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function hand_off_target(uuid, uuid, uuid) to service_role;

-- "Post automatically again": undoes the hand-off, for someone who may schedule without approval.
-- p_generation is the attempt number the page showed; anything newer means the post changed meanwhile.
-- A post already waiting for the owner goes back on the schedule only if its time is still ahead, so this
-- never sends something the moment it is pressed.
create function resume_auto_target(p_actor uuid, p_workspace_id uuid, p_target uuid, p_generation int) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  cur post_targets;
  v_due timestamptz;
begin
  if v_role is null or not schedules_directly(v_role, p_workspace_id) then raise exception 'not_allowed'; end if;
  select pt.* into cur from post_targets pt join posts p on p.id = pt.post_id
    where pt.id = p_target and p.workspace_id = p_workspace_id and p.deleted_at is null
    for update of pt;
  if not found then raise exception 'unknown_target'; end if;
  if cur.status = 'published' then raise exception 'already_posted'; end if;
  if cur.status = 'cancelled' then raise exception 'post_cancelled'; end if;
  if cur.attempt_generation <> p_generation then raise exception 'post_changed'; end if;
  if cur.by_hand_at is null then return; end if;
  if (select publish_mode::text from social_accounts where id = cur.account_id) = 'assisted' then
    raise exception 'hand_posted_account';
  end if;
  if cur.status = 'awaiting_owner' then
    select coalesce(cur.due_at, p.scheduled_at) into v_due from posts p where p.id = cur.post_id;
    if v_due is null or v_due <= engine_now() then raise exception 'time_in_past'; end if;
    if engine_update_target(p_target, jsonb_build_object('status', 'awaiting_owner', 'generation', cur.attempt_generation), 'scheduled',
         jsonb_build_object('generation', cur.attempt_generation + 1, 'alertedAt', null, 'jobDueAt', null, 'preflightAt', null),
         'the owner turned automatic posting back on', 'user', p_actor) is null then
      raise exception 'post_changed';
    end if;
    perform engine_resolve_alerts(jsonb_build_object('targetId', p_target));
  elsif cur.status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk') then
    raise exception 'post_in_flight';
  -- A new generation, so a run that already read the hand-off can't hand the post over after this, and a
  -- fresh pre-flight: the one done while it was hand-posted skipped the account's own checks.
  elsif engine_update_target(p_target, jsonb_build_object('status', cur.status, 'generation', cur.attempt_generation), null,
          jsonb_build_object('generation', cur.attempt_generation + 1, 'jobDueAt', null, 'preflightAt', null),
          'the owner turned automatic posting back on', 'user', p_actor) is null then
    raise exception 'post_changed';
  end if;
  update post_targets set by_hand_at = null where id = p_target;
end $$;

revoke all on function resume_auto_target(uuid, uuid, uuid, int) from public, anon, authenticated;
grant execute on function resume_auto_target(uuid, uuid, uuid, int) to service_role;

-- The read-only schedule feed says "You post it" for these too (apps/web/src/lib/feed.ts). A text
-- replacement of the stored definition, as in 0025, so the rest of the function stays as written.
do $do$
declare
  d text := pg_get_functiondef('public.feed_schedule(text,timestamptz,timestamptz)'::regprocedure);
  s_a constant text := 't.scheduled_in_app,';
begin
  if (length(d) - length(replace(d, s_a, ''))) / length(s_a) <> 1 then
    raise exception 'feed_schedule is not as migration 0025 left it';
  end if;
  execute replace(d, s_a, 't.scheduled_in_app, t.by_hand_at,');
end $do$;
