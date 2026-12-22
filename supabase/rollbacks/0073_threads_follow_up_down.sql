-- Undoes 0073: Threads stops being a follow-up platform, and the "no late replies" start time goes away.
-- Sends already recorded stay as they are.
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

drop function if exists follow_up_platform_since(text);
delete from engine_config where key = 'follow_up.since.threads';
