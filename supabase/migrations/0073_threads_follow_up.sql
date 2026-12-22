-- Threads follow-up replies (2026-12-22). Threads joins the platforms where Own Your Post replies under its own post.
-- The reply needs the threads_manage_replies permission: sign-in asks for it from this release, and an account
-- connected before that is refused by Threads (nothing goes out; the reply is marked failed with a "connect Threads
-- again" note).
--
-- No late replies (Mack, 2026-12-22): a post that may already have been out on a platform before replies began
-- there never gets one, even with a follow-up saved. "May have been out" counts from the first try to publish it,
-- not only from when Own Your Post confirmed it (a confirmation can come later than the post). The start time for
-- Threads is engine_config follow_up.since.threads, written the first time this runs and kept if it already exists
-- (the rollback leaves it, so undoing and redoing 0073 doesn't move it). Platforms with no start time reply as before.
-- The rule holds for first sends and for retries alike.
--
-- ORDER (Codex): put the app that knows Threads replies live FIRST, let runs of the old app finish (a few minutes),
-- THEN apply this. Applied while the old app still runs, the old app would mark a due Threads reply failed ("can't
-- reply on this platform yet"), and it stays failed until it is saved again. The new app works without this applied:
-- the database hands out no Threads replies and the post page's check comes back empty.
-- Removing it: supabase/rollbacks/0073_threads_follow_up_down.sql (switch follow_up.enabled off first and let runs finish).
create or replace function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon', 'threads']
$$;

-- When replies began on a platform: posts out before it get none. Missing key = always (-infinity).
create or replace function follow_up_platform_since(p_platform text) returns timestamptz language sql stable set search_path = public as $$
  select coalesce((select value::timestamptz from engine_config where key = 'follow_up.since.' || p_platform), '-infinity'::timestamptz)
$$;
revoke all on function follow_up_platform_since(text) from public, anon, authenticated;

-- The earliest moment this post may have been out: the first time it moved toward the platform (the append-only
-- state_transitions log, written in the same step that starts a try and before the platform is called, so neither a
-- crash nor a manual Retry can lose it), first_attempt_at, or its confirmation, whichever is first.
create index if not exists state_transitions_went_out on state_transitions (target_id, at)
  where to_status in ('publishing', 'outcome_unknown', 'platform_processing', 'published');
create or replace function follow_up_first_out(p_target_id uuid) returns timestamptz language sql stable set search_path = public as $$
  select min(st.at) from state_transitions st
  where st.target_id = p_target_id and st.to_status in ('publishing', 'outcome_unknown', 'platform_processing', 'published')
$$;
revoke all on function follow_up_first_out(uuid) from public, anon, authenticated;

-- True when a reply may go out under this post target: its platform can reply, and the post can't have been out
-- before replies began there.
create or replace function follow_up_target_ok(p_target_id uuid) returns boolean language sql stable set search_path = public as $$
  select coalesce((
    select s.platform::text = any (follow_up_platforms()) and pt.published_at is not null
      and least(pt.first_attempt_at, pt.published_at, follow_up_first_out(pt.id))
          >= follow_up_platform_since(s.platform::text)
    from post_targets pt join social_accounts s on s.id = pt.account_id
    where pt.id = p_target_id), false)
$$;
revoke all on function follow_up_target_ok(uuid) from public, anon, authenticated;

-- For the post page: this post's targets on a platform that can reply where a reply will never go out because the
-- post was (or may have been) out before replies began there.
create or replace function follow_up_too_early(p_workspace_id uuid, p_post_id uuid) returns setof uuid language sql stable set search_path = public as $$
  select pt.id from post_targets pt join posts p on p.id = pt.post_id and p.workspace_id = p_workspace_id
    join social_accounts s on s.id = pt.account_id
  where pt.post_id = p_post_id and s.platform::text = any (follow_up_platforms())
    and least(pt.first_attempt_at, pt.published_at, follow_up_first_out(pt.id))
        < follow_up_platform_since(s.platform::text)
$$;
revoke all on function follow_up_too_early(uuid, uuid) from public, anon, authenticated;
grant execute on function follow_up_too_early(uuid, uuid) to service_role;

insert into engine_config (key, value) values ('follow_up.since.threads', engine_now()::text)
  on conflict (key) do nothing;

create or replace function follow_up_due_rows(p_now timestamptz) returns table (target_id uuid, post_id uuid, workspace_id uuid, due_at timestamptz)
language sql stable set search_path = public as $$
  select pt.id, pt.post_id, f.workspace_id, greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes)
  from post_targets pt
  join post_follow_ups f on f.post_id = pt.post_id and f.enabled
  join posts p on p.id = pt.post_id and p.deleted_at is null
  join social_accounts s on s.id = pt.account_id
  where pt.status = 'published' and pt.platform_post_id is not null and pt.published_at is not null
    and pt.removed_at is null and pt.by_hand_at is null
    and coalesce(pt.confirmation, '') in ('read_back', 'accepted_only')
    and s.status = 'active' and coalesce(s.publish_mode, 'auto') = 'auto'
    -- a platform that can reply, and a post that went out after replies began there (0073)
    and follow_up_target_ok(pt.id)
    -- never to a platform the business blocked ("Never post to")
    and not exists (select 1 from workspace_holds h where h.workspace_id = f.workspace_id and s.platform = any (h.blocked_platforms))
    and follow_up_sending_on()
    and greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes) <= p_now
    and not exists (select 1 from follow_up_sends fs where fs.target_id = pt.id)
$$;
revoke all on function follow_up_due_rows(timestamptz) from public, anon, authenticated;

create or replace function follow_up_claim(p_limit integer, p_lease_seconds integer)
returns table (target_id uuid, account_id uuid, platform text, parent_id text, root_id text, body text, attempts integer, first_due_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_now timestamptz := engine_now();
begin
  update follow_up_sends fs set status = 'unknown', lease_until = null, updated_at = v_now,
    error = 'The run stopped while sending this reply, so it may or may not have gone out. Own Your Post did not send it again. Look under the post.'
    where fs.status = 'sending' and fs.lease_until < v_now;

  insert into follow_up_sends (target_id, post_id, workspace_id, status, first_due_at, due_at)
    select d.target_id, d.post_id, d.workspace_id, 'waiting', d.due_at, d.due_at from follow_up_due_rows(v_now) d
    on conflict on constraint follow_up_sends_pkey do nothing;

  return query
  with picked as (
    select fs.target_id from follow_up_sends fs
    join post_follow_ups f on f.post_id = fs.post_id and f.enabled
    join post_targets pt on pt.id = fs.target_id and pt.status = 'published' and pt.removed_at is null
    join social_accounts s on s.id = pt.account_id and s.status = 'active'
    where fs.status = 'waiting' and fs.due_at <= v_now
      and follow_up_sending_on()
      -- a retry is held to the same rules as a first send (0073)
      and follow_up_target_ok(pt.id)
      and not exists (select 1 from workspace_holds h where h.workspace_id = fs.workspace_id and s.platform = any (h.blocked_platforms))
      -- Still due by the follow-up as saved now (a save may have changed the delay since this row was made).
      and greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes) <= v_now
    order by fs.due_at
    limit greatest(p_limit, 0)
    -- The follow-up row is held (shared) until this claim commits, so a save can't change its words in between:
    -- a save that is under way is skipped (it is claimed next run, with the new words), and a save that comes after
    -- waits, then sees the send under way and refuses to reword it.
    for update of fs skip locked
    for share of f skip locked
  ), claimed as (
    update follow_up_sends fs set status = 'sending', attempts = fs.attempts + 1,
      lease_until = v_now + make_interval(secs => p_lease_seconds), updated_at = v_now
    from picked where fs.target_id = picked.target_id
    returning fs.target_id, fs.post_id, fs.attempts, fs.first_due_at
  )
  select c.target_id, pt.account_id, s.platform::text, coalesce(pt.overrides #>> '{threadPosted,-1,id}', pt.platform_post_id),
    coalesce(pt.overrides #>> '{threadPosted,0,id}', pt.platform_post_id), f.body, c.attempts, c.first_due_at
  from claimed c
  join post_targets pt on pt.id = c.target_id
  join social_accounts s on s.id = pt.account_id
  join post_follow_ups f on f.post_id = c.post_id;
end $$;
revoke all on function follow_up_claim(integer, integer) from public, anon, authenticated;
grant execute on function follow_up_claim(integer, integer) to service_role;

create or replace function engine_sweep_needed() returns boolean
language sql stable set search_path = public as $$
  select exists (
    -- pre-flight 30 minutes out, or a job missing, mistimed or overdue for a post due within 2 minutes
    select 1 from post_targets pt join posts p on p.id = pt.post_id
    where pt.status = 'scheduled' and coalesce(pt.due_at, p.scheduled_at) <= engine_now() + interval '30 minutes'
      and (pt.preflight_at is null
        or (coalesce(pt.due_at, p.scheduled_at) <= engine_now() + interval '2 minutes'
          and (pt.job_due_at is distinct from coalesce(pt.due_at, p.scheduled_at)
            or coalesce(pt.due_at, p.scheduled_at) < engine_now() - interval '20 seconds')))
  ) or exists (
    select 1 from post_targets where status = 'publishing' and lease_until < engine_now()
  ) or exists (
    select 1 from post_targets where status in ('outcome_unknown', 'platform_processing') and next_check_at <= engine_now()
  ) or exists (
    select 1 from post_targets where status in ('failed', 'at_risk', 'awaiting_owner') and alerted_at is null
  ) or exists (
    -- posts held for an account that is healthy again
    select 1 from post_targets pt join social_accounts s on s.id = pt.account_id
    where pt.status = 'at_risk' and pt.last_error_affects_account and s.status = 'active'
  ) or exists (
    select 1 from alerts where resolved_at is null and notified_at is null and (severity = 'red' or code = 'assisted.your_turn')
  ) or exists (
    select 1 from follow_up_due_rows(engine_now())
  ) or exists (
    select 1 from follow_up_sends where status = 'sending' and lease_until < engine_now()
  ) or exists (
    -- a retry that is due, while the follow-up is still on and the post still up
    select 1 from follow_up_sends fs
    join post_follow_ups f on f.post_id = fs.post_id and f.enabled
    join post_targets pt on pt.id = fs.target_id and pt.status = 'published' and pt.removed_at is null
    join social_accounts s on s.id = pt.account_id and s.status = 'active'
    where fs.status = 'waiting' and fs.due_at <= engine_now()
      and follow_up_sending_on()
      and follow_up_target_ok(pt.id)
      and not exists (select 1 from workspace_holds h where h.workspace_id = fs.workspace_id and s.platform = any (h.blocked_platforms))
  )
$$;
revoke all on function engine_sweep_needed() from public, anon, authenticated;
