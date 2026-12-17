-- X post numbers are now read too, but only twice: 1 day and 7 days after a post went out. X charges $0.005 for
-- each post read (docs.x.com pricing), from the same credit that pays for posting, so X does not get the full
-- schedule the free platforms get (results_schedule, 15 reads). Mack chose this on 2026-12-17.
-- Only results_due changes, and x_results_schedule is new. Apply before deploying the app change; the old app's
-- X connector returns no numbers, so an X read taken by the old app is marked "nothing" and costs nothing.

create or replace function x_results_schedule() returns interval[]
language sql immutable as $$
  select array['24 hours', '7 days']::interval[]
$$;

create or replace function results_due(p_limit integer) returns table (target_id uuid, account_id uuid, platform platform, platform_post_id text)
language sql stable security definer set search_path = public as $$
  select pt.id, pt.account_id, a.platform, pt.platform_post_id
  from post_targets pt
  join social_accounts a on a.id = pt.account_id
  join posts p on p.id = pt.post_id
  left join result_reads r on r.target_id = pt.id
  where pt.status = 'published' and p.deleted_at is null and pt.removed_at is null
    -- Bluesky's counts are public and need no sign-in, so its posts stay on the schedule even if the account
    -- was later switched to posting by hand. The others need the account's live sign-in.
    and (a.platform = 'bluesky' or (a.publish_mode = 'auto' and a.status = 'active'))
    and a.platform in ('instagram', 'facebook_page', 'threads', 'bluesky', 'mastodon', 'youtube', 'pinterest', 'x')
    and pt.confirmation in ('read_back', 'accepted_only')
    and pt.platform_post_id is not null and pt.platform_post_id not like 'container:%'
    and pt.published_at is not null and pt.published_at > engine_now() - interval '91 days'
    -- Pinterest gives totals for a date range at most 90 days back, so a Pin is read only while that range still
    -- starts before it went up (its last read is the 86-day one). Otherwise its first day would drop out.
    and (a.platform <> 'pinterest' or pt.published_at > engine_now() - interval '89 days')
    -- A platform that asked to slow down for one post holds back every post on that account until then.
    and not exists (select 1 from result_reads w join post_targets wt on wt.id = w.target_id
                    where wt.account_id = pt.account_id and w.retry_at > engine_now())
    and exists (select 1 from unnest(case when a.platform = 'x' then x_results_schedule() else results_schedule() end) o
                where pt.published_at + o <= engine_now() and (r.read_at is null or r.read_at < pt.published_at + o))
  order by pt.account_id, pt.published_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 500))
$$;

revoke all on function results_due(integer) from public, anon, authenticated;
grant execute on function results_due(integer) to service_role;
revoke all on function x_results_schedule() from public, anon, authenticated;
grant execute on function x_results_schedule() to service_role;
