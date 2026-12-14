-- Post numbers are now read for Mastodon, YouTube and Pinterest too (docs/platforms/<platform>.md), on the same
-- schedule as 0039 (Pinterest stops after the 86-day read). Posts taken down from their platform (0057's
-- removed_at) are no longer read.
-- Only results_due changes. Apply before deploying the app change; the old app reads these platforms as empty.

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
    and a.platform in ('instagram', 'facebook_page', 'threads', 'bluesky', 'mastodon', 'youtube', 'pinterest')
    and pt.confirmation in ('read_back', 'accepted_only')
    and pt.platform_post_id is not null and pt.platform_post_id not like 'container:%'
    and pt.published_at is not null and pt.published_at > engine_now() - interval '91 days'
    -- Pinterest gives totals for a date range at most 90 days back, so a Pin is read only while that range still
    -- starts before it went up (its last read is the 86-day one). Otherwise its first day would drop out.
    and (a.platform <> 'pinterest' or pt.published_at > engine_now() - interval '89 days')
    -- A platform that asked to slow down for one post holds back every post on that account until then.
    and not exists (select 1 from result_reads w join post_targets wt on wt.id = w.target_id
                    where wt.account_id = pt.account_id and w.retry_at > engine_now())
    and exists (select 1 from unnest(results_schedule()) o
                where pt.published_at + o <= engine_now() and (r.read_at is null or r.read_at < pt.published_at + o))
  order by pt.account_id, pt.published_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 500))
$$;

revoke all on function results_due(integer) from public, anon, authenticated;
grant execute on function results_due(integer) to service_role;
