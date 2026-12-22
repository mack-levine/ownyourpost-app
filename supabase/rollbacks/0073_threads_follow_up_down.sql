-- Undoes 0073: Threads stops being a follow-up platform, and the functions go back to their 0072 form.
-- A Threads reply still waiting for a retry is closed as failed first, because the 0072 claim doesn't check the
-- platform. The start time (engine_config follow_up.since.threads) is kept on purpose: if 0073 runs again it keeps
-- the first start time, so posts from before then still get no reply.
-- Run it as ONE transaction (one script). Safest: switch follow_up.enabled off and let runs finish first.
-- The lock waits for any claim in progress (it inserts and updates follow_up_sends) and holds new ones off until
-- this is done, so no Threads send is created or handed out unseen while it runs.
lock table follow_up_sends in share row exclusive mode;

update follow_up_sends fs set status = 'failed', lease_until = null, updated_at = engine_now(),
    error = 'Threads replies were turned off before this reply went out, so Own Your Post did not send it.'
  from post_targets pt join social_accounts s on s.id = pt.account_id
  where pt.id = fs.target_id and s.platform::text = 'threads' and fs.status = 'waiting';
-- One being sent right now is marked "check it" (unknown): never tried again, and its run's late answer changes
-- nothing, because follow_up_finish only updates a row still marked sending.
update follow_up_sends fs set status = 'unknown', lease_until = null, updated_at = engine_now(),
    error = 'Threads replies were turned off while this reply was being sent, so it may or may not have gone out. Own Your Post did not send it again. Look under the post.'
  from post_targets pt join social_accounts s on s.id = pt.account_id
  where pt.id = fs.target_id and s.platform::text = 'threads' and fs.status = 'sending';

create or replace function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon']
$$;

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
    and s.status = 'active' and coalesce(s.publish_mode, 'auto') = 'auto' and s.platform::text = any (follow_up_platforms())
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
      and not exists (select 1 from workspace_holds h where h.workspace_id = fs.workspace_id and s.platform = any (h.blocked_platforms))
  )
$$;
revoke all on function engine_sweep_needed() from public, anon, authenticated;

drop function if exists follow_up_too_early(uuid, uuid);
drop function if exists follow_up_target_ok(uuid);
drop function if exists follow_up_platform_since(text);
drop function if exists follow_up_first_out(uuid);
drop index if exists state_transitions_went_out;
