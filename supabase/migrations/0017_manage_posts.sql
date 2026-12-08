-- Migration 0017 (2026-11-12): everything a person needs to manage a post after writing it.
--   revise_post     change the words, the time, the accounts, each account's own wording and the photos
--                   of a post that has not gone out
--   reschedule_post move a post to another time, keeping its words
--   skip_stale_reminders  clear reminders nobody acted on, in one go
--   delete_post     cancel what is waiting and take the post off the calendar (kept in the record)
--   restore_post    bring a deleted post back onto the calendar (it stays cancelled; use it as a new post)
--   set_post_label  a campaign label for filtering the calendar and the results page
--   record_results  likes, comments, shares, views, clicks and saves for a post that went out
--   set_media_alt   the description (alt text) of a photo
--   create_post     gains p_hold: a post proposed with a time that waits for approval
-- feed_schedule leaves deleted posts out.

alter table posts add column deleted_at timestamptz;
alter table posts add column deleted_by uuid;
create index posts_live_idx on posts (workspace_id, scheduled_at) where deleted_at is null;

-- ---------- Revise a post that has not gone out ----------
-- p_targets is the full list of accounts the post should go to: [{accountId, caption?}]. Accounts no
-- longer listed are cancelled; new ones are added; kept ones take the new wording. p_media is the full
-- ordered list of photos. The words, the time and every state change are then handled by update_post,
-- so the rules for editing (who may schedule, what happens to a post that is "your turn") stay in one place.
create function revise_post(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_caption text, p_scheduled_at timestamptz,
  p_targets jsonb, p_media uuid[] default '{}', p_child_ok boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  v_blocked platform[];
  v_child boolean;
  v_media uuid[] := coalesce(p_media, '{}');
  v_n integer := cardinality(coalesce(p_media, '{}'));
  v_renditions jsonb := '[]'::jsonb;
  v_alts jsonb := '[]'::jsonb;
  v_type text;
  v_overrides jsonb;
  v_wanted uuid[];
  v_target uuid;
  t jsonb;
  a social_accounts;
  cur post_targets;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if not exists (select 1 from post_targets where post_id = p_post_id and status <> 'cancelled') then raise exception 'post_cancelled'; end if;
  if exists (select 1 from post_targets where post_id = p_post_id
             and status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'cancelled')) then
    raise exception 'post_in_flight';
  end if;
  select array_agg((x ->> 'accountId')::uuid) into v_wanted from jsonb_array_elements(p_targets) x;
  if cardinality(v_wanted) <> (select count(distinct w) from unnest(v_wanted) w) then raise exception 'unknown_account'; end if;

  if v_n > 10 then raise exception 'too_many_photos'; end if;
  if v_n <> (select count(distinct m) from unnest(v_media) m)
     or v_n <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  select blocked_platforms, require_child_consent into v_blocked, v_child from workspace_holds where workspace_id = p_workspace_id;
  if v_n > 0 and coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;
  if v_n > 0 then
    select jsonb_agg(jsonb_build_object('assetId', m.id, 'specKey', 'original', 'url', '', 'mime', m.mime,
             'width', m.width, 'height', m.height, 'bytes', m.bytes) order by u.o),
           jsonb_agg(coalesce(m.alt_text, '') order by u.o)
      into v_renditions, v_alts
      from unnest(v_media) with ordinality as u(id, o) join media_assets m on m.id = u.id;
  end if;

  -- Photos: the new ordered list replaces the old one.
  delete from post_media where post_id = p_post_id;
  insert into post_media (post_id, asset_id, position)
    select p_post_id, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);
  if v_n > 0 and coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;

  -- Accounts taken off the post.
  for cur in select * from post_targets where post_id = p_post_id and status <> 'cancelled' and not (account_id = any(v_wanted)) loop
    if not move_target(cur.id, 'cancelled', '{}'::jsonb, 'account taken off the post', p_actor) then raise exception 'post_changed'; end if;
  end loop;

  -- Accounts kept or added, each with its own wording and the photos in the shape its platform takes.
  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    v_type := coalesce(t ->> 'postType', 'text');
    v_overrides := case when coalesce(trim(t ->> 'caption'), '') = '' then '{}'::jsonb else jsonb_build_object('caption', t ->> 'caption') end;

    if v_n > 0 and a.publish_mode <> 'assisted' then
      if a.platform not in ('bluesky', 'threads') then raise exception 'photos_hand_posted_only'; end if;
      if a.platform = 'bluesky' and v_n > 4 then raise exception 'too_many_photos_bluesky'; end if;
      if exists (select 1 from media_assets where id = any(v_media) and mime not in ('image/jpeg', 'image/png')) then
        raise exception 'photo_type_auto';
      end if;
      if exists (select 1 from media_assets where id = any(v_media) and (bytes is null or bytes > 1000000)) then
        raise exception 'photo_too_big_auto';
      end if;
      if exists (select 1 from media_assets where id = any(v_media)
                 and (coalesce(width, 0) < 1 or coalesce(height, 0) < 1
                      or width::numeric / height < 0.1 or width::numeric / height > 10)) then
        raise exception 'photo_shape_auto';
      end if;
      v_type := case when a.platform = 'threads' and v_n > 1 then 'carousel' else 'feed_image' end;
      v_overrides := v_overrides || jsonb_build_object('altText', v_alts);
    end if;

    select id into v_target from post_targets where post_id = p_post_id and account_id = a.id and status <> 'cancelled';
    if v_target is null and exists (select 1 from post_targets where post_id = p_post_id and account_id = a.id) then
      -- A post holds one row per account, and a cancelled row is final. Use the post as a new post instead.
      raise exception 'account_was_removed';
    end if;
    if v_target is null then
      insert into post_targets (post_id, account_id, status, post_type, overrides, due_at, media)
        values (p_post_id, a.id, 'draft', v_type, v_overrides, null,
          case when v_n > 0 and a.publish_mode <> 'assisted' then v_renditions else '[]'::jsonb end)
        returning id into v_target;
      insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
        values (v_target, null, 'draft', 'account added to the post', 'user', p_actor, engine_now());
    else
      update post_targets set post_type = v_type, overrides = v_overrides,
        media = case when v_n > 0 and a.publish_mode <> 'assisted' then v_renditions else '[]'::jsonb end
        where id = v_target;
    end if;
  end loop;

  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.revise', 'post', p_post_id,
      jsonb_build_object('targets', jsonb_array_length(p_targets), 'photos', v_n)
    from workspaces w where w.id = p_workspace_id;

  -- The words, the time and the state of every account.
  perform update_post(p_actor, p_workspace_id, p_post_id, p_caption, p_scheduled_at);
end $$;

-- ---------- Move a post to another time, keeping its words ----------
-- The calendar's drag and drop and the bulk move. The caption is read here, under the same lock update_post
-- takes, so a move can never put back words someone changed a moment earlier.
create function reschedule_post(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_scheduled_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_caption text;
begin
  if p_scheduled_at is null then raise exception 'no_time'; end if;
  select base_caption into v_caption from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  perform update_post(p_actor, p_workspace_id, p_post_id, v_caption, p_scheduled_at);
end $$;

-- ---------- Clear reminders nobody acted on ----------
-- Cancels every "your turn to post" that has been due for longer than p_older_than, in every business where
-- the caller may write posts. Each row is locked and checked in the same statement that picks it, so a
-- reminder someone rescheduled or marked posted a moment ago is never touched. Returns how many it skipped.
create function skip_stale_reminders(p_actor uuid, p_older_than interval) returns integer
language plpgsql security definer set search_path = public as $$
declare
  cur record;
  n integer := 0;
begin
  if p_actor is null or p_older_than is null or p_older_than < interval '1 hour' then raise exception 'bad_request'; end if;
  for cur in
    select t.id
    from post_targets t
    join posts p on p.id = t.post_id
    join memberships m on m.workspace_id = p.workspace_id and m.user_id = p_actor and m.role in ('owner', 'admin', 'editor')
    where t.status = 'awaiting_owner' and t.due_at < engine_now() - p_older_than and p.deleted_at is null
    order by t.due_at
    limit 200
    for update of t
  loop
    if move_target(cur.id, 'cancelled', '{}'::jsonb, 'skipped: reminder more than two days late', p_actor) then n := n + 1; end if;
  end loop;
  perform engine_refresh_post_status(x.post_id) from (
    select distinct t.post_id from post_targets t join state_transitions s on s.target_id = t.id
    where s.actor_id = p_actor and s.reason = 'skipped: reminder more than two days late' and s.at >= engine_now() - interval '1 minute') x;
  return n;
end $$;

-- ---------- Delete and restore ----------
-- A post with proof (something went out) or something in flight is the record and stays. Everything
-- else can be deleted: what is waiting is cancelled, and the post leaves the calendar.
create function delete_post(p_actor uuid, p_workspace_id uuid, p_post_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  cur post_targets;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  perform 1 from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if exists (select 1 from post_targets where post_id = p_post_id and status = 'published') then raise exception 'post_has_proof'; end if;
  if exists (select 1 from post_targets where post_id = p_post_id and status in ('publishing', 'outcome_unknown', 'platform_processing')) then
    raise exception 'post_in_flight';
  end if;
  for cur in select * from post_targets where post_id = p_post_id and status <> 'cancelled' loop
    if not move_target(cur.id, 'cancelled', '{}'::jsonb, 'post deleted', p_actor) then raise exception 'post_changed'; end if;
    perform engine_resolve_alerts(jsonb_build_object('targetId', cur.id));
  end loop;
  perform engine_refresh_post_status(p_post_id);
  update posts set deleted_at = engine_now(), deleted_by = p_actor where id = p_post_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.delete', 'post', p_post_id from workspaces w where w.id = p_workspace_id;
end $$;

create function restore_post(p_actor uuid, p_workspace_id uuid, p_post_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  update posts set deleted_at = null, deleted_by = null
    where id = p_post_id and workspace_id = p_workspace_id and deleted_at is not null;
  if not found then raise exception 'unknown_post'; end if;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.restore', 'post', p_post_id from workspaces w where w.id = p_workspace_id;
end $$;

-- ---------- Campaign label ----------
create function set_post_label(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_label text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_label text := nullif(trim(coalesce(p_label, '')), '');
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if length(v_label) > 40 then raise exception 'label_too_long'; end if;
  update posts set campaign = v_label where id = p_post_id and workspace_id = p_workspace_id;
  if not found then raise exception 'unknown_post'; end if;
end $$;

-- ---------- Results for a post that went out ----------
-- Numbers typed in by a person (source 'entered by hand') or read from a platform's public API.
-- Each save is a new row, so the history of a post's numbers is kept.
create function record_results(p_actor uuid, p_workspace_id uuid, p_target_id uuid, p_metrics jsonb, p_source text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  k text;
  v numeric;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  perform 1 from post_targets pt join posts p on p.id = pt.post_id
    where pt.id = p_target_id and p.workspace_id = p_workspace_id and pt.status = 'published';
  if not found then raise exception 'not_published'; end if;
  if jsonb_typeof(p_metrics) <> 'object' or p_metrics = '{}'::jsonb then raise exception 'no_numbers'; end if;
  if coalesce(trim(p_source), '') = '' or length(p_source) > 60 then raise exception 'bad_source'; end if;
  for k in select jsonb_object_keys(p_metrics) loop
    if k not in ('likes', 'comments', 'shares', 'views', 'clicks', 'saves') then raise exception 'bad_metric'; end if;
    if jsonb_typeof(p_metrics -> k) <> 'number' then raise exception 'bad_number'; end if;
    v := (p_metrics ->> k)::numeric;
    if v < 0 or v > 1000000000 or v <> trunc(v) then raise exception 'bad_number'; end if;
    insert into metrics_snapshots (target_id, captured_at, metric, value, source_field)
      values (p_target_id, engine_now(), k, v, trim(p_source));
  end loop;
end $$;

-- ---------- Photo descriptions ----------
create function set_media_alt(p_actor uuid, p_workspace_id uuid, p_asset_id uuid, p_alt text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if length(coalesce(p_alt, '')) > 1000 then raise exception 'alt_too_long'; end if;
  update media_assets set alt_text = nullif(trim(coalesce(p_alt, '')), '') where id = p_asset_id and workspace_id = p_workspace_id;
  if not found then raise exception 'unknown_photo'; end if;
end $$;

revoke all on function revise_post(uuid, uuid, uuid, text, timestamptz, jsonb, uuid[], boolean) from public, anon, authenticated;
revoke all on function reschedule_post(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function reschedule_post(uuid, uuid, uuid, timestamptz) to service_role;
revoke all on function skip_stale_reminders(uuid, interval) from public, anon, authenticated;
grant execute on function skip_stale_reminders(uuid, interval) to service_role;
revoke all on function delete_post(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function restore_post(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function set_post_label(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function record_results(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function set_media_alt(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function revise_post(uuid, uuid, uuid, text, timestamptz, jsonb, uuid[], boolean) to service_role;
grant execute on function delete_post(uuid, uuid, uuid) to service_role;
grant execute on function restore_post(uuid, uuid, uuid) to service_role;
grant execute on function set_post_label(uuid, uuid, uuid, text) to service_role;
grant execute on function record_results(uuid, uuid, uuid, jsonb, text) to service_role;
grant execute on function set_media_alt(uuid, uuid, uuid, text) to service_role;

-- ---------- The read-only feed leaves deleted posts out ----------
create or replace function feed_schedule(p_key_hash text, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_key feed_keys;
begin
  if length(coalesce(p_key_hash, '')) <> 64 then return null; end if;
  select * into v_key from feed_keys where key_sha256 = lower(p_key_hash) and revoked_at is null;
  if not found then return null; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '75 days' then
    raise exception 'bad_range';
  end if;
  update feed_keys set last_used_at = engine_now() where id = v_key.id;

  return (with r as (
      select
        coalesce(p.scheduled_at, t.published_at) as sort_at,
        w.name as business,
        a.platform::text as platform,
        a.handle,
        a.publish_mode,
        t.status::text as status,
        p.id as post_id,
        p.scheduled_at,
        p.scheduled_tz,
        t.published_at,
        t.permalink,
        coalesce(nullif(t.overrides ->> 'caption', ''), p.base_caption) as caption,
        (select count(*) from post_media m where m.post_id = p.id)::int as photos,
        t.last_error_message
      from post_targets t
      join posts p on p.id = t.post_id
      join workspaces w on w.id = p.workspace_id
      join social_accounts a on a.id = t.account_id
      where p.workspace_id = any(v_key.workspace_ids)
        and p.deleted_at is null
        and t.status <> 'cancelled'
        and ((p.scheduled_at >= p_from and p.scheduled_at < p_to)
          or (t.published_at >= p_from and t.published_at < p_to)
          or (p.scheduled_at is null and t.status in ('draft', 'pending_approval', 'approved')))
      order by sort_at nulls last, business, platform, post_id
      limit 501
    ), n as (select row_number() over (order by sort_at nulls last, business, platform, post_id) as i, r.* from r)
    select jsonb_build_object(
      'label', v_key.label,
      'truncated', exists (select 1 from n where i > 500),
      'posts', coalesce((select jsonb_agg(to_jsonb(n) - 'i' order by i) from n where i <= 500), '[]'::jsonb)));
end $$;

-- ---------- A post proposed with a time, held for approval ----------
-- create_post takes one more switch, p_hold. With it, a post that has a time waits for approval even when
-- its author could schedule directly. The daily desk uses it for accounts the owner posts to by hand: the post
-- shows on his to-do list with its proposed time and one Approve button, instead of sitting as a draft
-- with no time. Nothing is scheduled until a person approves it. Everything else is as in migration 0015.
drop function create_post(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean);

create function create_post(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb,
  p_media uuid[] default '{}', p_child_ok boolean default false, p_hold boolean default false
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_status target_status;
  v_post uuid;
  v_target uuid;
  v_blocked platform[];
  v_child boolean;
  v_media uuid[] := coalesce(p_media, '{}');
  v_n integer := cardinality(coalesce(p_media, '{}'));
  v_renditions jsonb;
  v_alts jsonb;
  v_type text;
  v_overrides jsonb;
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  if v_n > 10 then raise exception 'too_many_photos'; end if;
  if v_n <> (select count(distinct m) from unnest(v_media) m)
     or v_n <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  select blocked_platforms, require_child_consent into v_blocked, v_child from workspace_holds where workspace_id = p_workspace_id;
  if v_n > 0 and coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;
  v_status := case when p_scheduled_at is null then 'draft'
                   when coalesce(p_hold, false) then 'pending_approval'
                   when schedules_directly(v_role, p_workspace_id) then 'scheduled' else 'pending_approval' end;

  if v_n > 0 then
    select jsonb_agg(jsonb_build_object('assetId', m.id, 'specKey', 'original', 'url', '', 'mime', m.mime,
             'width', m.width, 'height', m.height, 'bytes', m.bytes) order by u.o),
           jsonb_agg(coalesce(m.alt_text, '') order by u.o)
      into v_renditions, v_alts
      from unnest(v_media) with ordinality as u(id, o) join media_assets m on m.id = u.id;
  end if;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  insert into post_media (post_id, asset_id, position)
    select v_post, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);
  if v_n > 0 and coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    v_type := coalesce(t ->> 'postType', 'text');
    v_overrides := case when t ->> 'caption' is null then '{}'::jsonb else jsonb_build_object('caption', t ->> 'caption') end;

    if v_n > 0 and a.publish_mode <> 'assisted' then
      if a.platform not in ('bluesky', 'threads') then raise exception 'photos_hand_posted_only'; end if;
      if a.platform = 'bluesky' and v_n > 4 then raise exception 'too_many_photos_bluesky'; end if;
      if exists (select 1 from media_assets where id = any(v_media) and mime not in ('image/jpeg', 'image/png')) then
        raise exception 'photo_type_auto';
      end if;
      if exists (select 1 from media_assets where id = any(v_media) and (bytes is null or bytes > 1000000)) then
        raise exception 'photo_too_big_auto';
      end if;
      if exists (select 1 from media_assets where id = any(v_media)
                 and (coalesce(width, 0) < 1 or coalesce(height, 0) < 1
                      or width::numeric / height < 0.1 or width::numeric / height > 10)) then
        raise exception 'photo_shape_auto';
      end if;
      v_type := case when a.platform = 'threads' and v_n > 1 then 'carousel' else 'feed_image' end;
      v_overrides := v_overrides || jsonb_build_object('altText', v_alts);
    end if;

    insert into post_targets (post_id, account_id, status, post_type, overrides, due_at, media)
      values (v_post, a.id, v_status, v_type, v_overrides, p_scheduled_at,
        case when v_n > 0 and a.publish_mode <> 'assisted' then v_renditions else '[]'::jsonb end)
      returning id into v_target;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_target, null, v_status, case when coalesce(p_hold, false) then 'proposed with a time, waiting for approval' else 'created in the composer' end, 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.create', 'post', v_post,
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets), 'photos', v_n, 'held', case when coalesce(p_hold, false) then true end,
        'child_ok', case when v_n > 0 and coalesce(v_child, false) then true end)
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

revoke all on function create_post(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, boolean) from public, anon, authenticated;
grant execute on function create_post(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, boolean) to service_role;
