-- A nightly reset for the demo business that directory reviewers sign in to (2026-12-11), so each reviewer
-- starts from an empty calendar and with every self-posting platform blocked again.
--
-- Which business is the demo lives in data, not here: engine_config 'demo_workspace_id'. With no such row
-- the reset does nothing, so every other database (and every real business) is left alone.
-- Posts go through delete_post, the same soft delete as the Delete button: what was waiting is cancelled and
-- the post leaves the calendar; the rows stay. Posts with proof or in flight are kept, as delete_post keeps them.
-- Not reset: photos (no soft delete), keys and sign-ins (Claude stays connected), webhooks, removed accounts.

create function demo_reset() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_owner uuid;
  p record;
  n int := 0;
begin
  begin
    select value::uuid into v_ws from engine_config where key = 'demo_workspace_id';
  exception when invalid_text_representation then
    raise warning 'demo_reset: demo_workspace_id is not an id';
    return 0;
  end;
  if v_ws is null then return 0; end if;
  select user_id into v_owner from memberships where workspace_id = v_ws and role = 'owner' order by created_at, user_id limit 1;
  if v_owner is null then return 0; end if;

  update workspace_holds set blocked_platforms = array(select distinct x from unnest(coalesce(blocked_platforms, '{}')
      || '{bluesky,mastodon,telegram,discord,slack,instagram,facebook_page,threads,tiktok}'::platform[]) x order by x)
    where workspace_id = v_ws;

  for p in select id from posts where workspace_id = v_ws and deleted_at is null loop
    begin
      perform delete_post(v_owner, v_ws, p.id);
      n := n + 1;
    exception when raise_exception then
      -- Only delete_post's own refusals are skipped; anything else fails the run so pg_cron records it.
      if sqlerrm not in ('post_has_proof', 'post_in_flight', 'post_changed', 'unknown_post') then raise; end if;
      raise warning 'demo_reset: kept post %: %', p.id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

revoke all on function demo_reset() from public, anon, authenticated;

-- 08:00 UTC is 3 or 4 AM in New York. Needs pg_cron, which Supabase has and the test database doesn't.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('ownyourpost-demo-reset', '0 8 * * *', 'select public.demo_reset()');
  end if;
end $$;
