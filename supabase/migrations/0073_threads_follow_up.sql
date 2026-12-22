-- Threads follow-up replies (2026-12-22). Threads joins the platforms where Own Your Post replies under its own post.
-- The reply needs the threads_manage_replies permission: sign-in asks for it from this release, and an account
-- connected before that is refused by Threads (nothing goes out; the reply is marked failed with a "connect Threads
-- again" note).
--
-- No late replies: a post that was already out on a platform before replies were turned on for that platform never
-- gets one, even if its follow-up was saved (Mack, 2026-12-22). The time Threads replies start is kept in
-- engine_config follow_up.since.threads; platforms without such a key reply as before.
-- Removing it: supabase/rollbacks/0073_threads_follow_up_down.sql.
create or replace function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon', 'threads']
$$;

-- When replies began on a platform: posts published before it get none. Missing key = always (-infinity).
create function follow_up_platform_since(p_platform text) returns timestamptz language sql stable set search_path = public as $$
  select coalesce((select value::timestamptz from engine_config where key = 'follow_up.since.' || p_platform), '-infinity'::timestamptz)
$$;
revoke all on function follow_up_platform_since(text) from public, anon, authenticated;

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
    and s.status = 'active' and coalesce(s.publish_mode, 'auto') = 'auto' and s.platform::text = any (follow_up_platforms())
    -- never under a post that was already out before replies were turned on for its platform (0073)
    and pt.published_at >= follow_up_platform_since(s.platform::text)
    -- never to a platform the business blocked ("Never post to")
    and not exists (select 1 from workspace_holds h where h.workspace_id = f.workspace_id and s.platform = any (h.blocked_platforms))
    and follow_up_sending_on()
    and greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes) <= p_now
    and not exists (select 1 from follow_up_sends fs where fs.target_id = pt.id)
$$;
revoke all on function follow_up_due_rows(timestamptz) from public, anon, authenticated;
