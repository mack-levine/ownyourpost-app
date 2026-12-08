-- Photos on posts SentStamp publishes itself (2026-11-11). Until now photos went only to hand-posted
-- accounts. Bluesky and Threads now take them on automatic accounts too, within limits both platforms
-- accept (docs/platforms/bluesky.md, docs/platforms/threads.md): JPEG or PNG, at most 1,000,000 bytes,
-- width divided by height between 0.1 and 10; Bluesky at most 4 photos.
--
-- create_post now also writes, for each automatic account, the photos' details into post_targets.media
-- (one rendition per photo, its link left empty) and their alt text into overrides.altText, so pre-flight
-- checks the real photos. The posting run signs a fresh link for each photo just before it posts.
--
-- The child-consent check is unchanged: a graphic from the daily desk goes through it like any photo.

create or replace function create_post(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb,
  p_media uuid[] default '{}', p_child_ok boolean default false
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
      values (v_target, null, v_status, 'created in the composer', 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.create', 'post', v_post,
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets), 'photos', v_n,
        'child_ok', case when v_n > 0 and coalesce(v_child, false) then true end)
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

revoke all on function create_post(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean) from public, anon, authenticated;

-- ---------- Graphics from the daily desk ----------
-- The desk runs on the owner's PC and hands a finished graphic to /api/desk/media with a key. Only the key's
-- SHA-256 is stored here (engine_config 'desk_key_sha256'), with the user the desk works for
-- ('desk_user_id'). Neither is set by a migration: with no key stored, the route refuses everything.

-- The user the desk works for, if the key's hash matches; null otherwise.
create function desk_actor(p_key_hash text) returns uuid
language sql stable security definer set search_path = public as $$
  select (select value from engine_config where key = 'desk_user_id')::uuid
  where length(coalesce(p_key_hash, '')) = 64
    and exists (select 1 from engine_config where key = 'desk_key_sha256' and value = lower(p_key_hash))
$$;

-- Records a graphic the route has already stored. It gets no exemption from the child-consent check.
create function desk_add_graphic(
  p_actor uuid, p_workspace_id uuid, p_asset_id uuid, p_key text, p_mime text, p_bytes bigint,
  p_width integer, p_height integer, p_checksum text, p_alt text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if p_mime not in ('image/jpeg', 'image/png') then raise exception 'photo_type_auto'; end if;
  if coalesce(p_bytes, 0) < 1 or p_bytes > 1000000 then raise exception 'photo_too_big_auto'; end if;
  if coalesce(trim(p_alt), '') = '' or length(p_alt) > 1000 then raise exception 'alt_text_needed'; end if;
  insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, alt_text, source)
    values (p_asset_id, p_workspace_id, p_key, p_checksum, p_mime, p_width, p_height, p_bytes, trim(p_alt), 'imported');
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'agent', p_actor, 'media.desk_graphic', 'media_asset', p_asset_id,
      jsonb_build_object('key', p_key, 'mime', p_mime, 'bytes', p_bytes)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function desk_actor(text) from public, anon, authenticated;
revoke all on function desk_add_graphic(uuid, uuid, uuid, text, text, bigint, integer, integer, text, text) from public, anon, authenticated;
grant execute on function desk_actor(text) to service_role;
grant execute on function desk_add_graphic(uuid, uuid, uuid, text, text, bigint, integer, integer, text, text) to service_role;
