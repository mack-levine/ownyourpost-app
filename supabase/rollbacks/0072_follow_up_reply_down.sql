-- Undo for 0072_follow_up_reply (not a migration: run by hand only if follow-up replies are being taken out).
-- Before running it: turn the master switch off (delete engine_config follow_up.enabled) and keep a copy of
-- follow_up_sends if you want the record of which replies went out. Replies already posted stay on the platforms.
-- It puts engine_sweep_needed back exactly as 0008 made it (the version live before 0072).
begin;

drop function if exists follow_up_claim(integer, integer);
drop function if exists follow_up_finish(uuid, text, jsonb, text, text, timestamptz, boolean);
drop function if exists set_follow_up(uuid, uuid, uuid, text, integer, boolean);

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
  )
$$;
revoke all on function engine_sweep_needed() from public, anon, authenticated;

drop function if exists follow_up_due_rows(timestamptz);
drop function if exists follow_up_went_out(text, jsonb);
drop function if exists follow_up_sending_on();
drop function if exists follow_up_platforms();
drop table if exists follow_up_sends;
drop table if exists post_follow_ups;
delete from engine_config where key = 'follow_up.enabled';

commit;
