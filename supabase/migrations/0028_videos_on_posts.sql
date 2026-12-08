-- Migration 0028 (2026-11-12): videos from the desk, and a post's photos or video set on their own.
--
-- The owner asked for his scheduled Instagram, Facebook, TikTok, YouTube, Threads and Pinterest posts to show
-- their videos in SentStamp. Those videos were uploaded straight into each app; SentStamp had none.
--
-- desk_add_video records a video the desk's key uploaded (route /api/desk/video): MP4, MOV or WebM, at most
-- 50 MB, with a description. The desk's own photos still go through desk_add_graphic.
--
-- set_post_media replaces a post's photos or video without touching its words, time or accounts. It is
-- the one way to give media to a post scheduled inside another app, which cannot be edited (migration
-- 0026): nothing goes out from SentStamp for that account, so the media is what SentStamp shows. It
-- refuses a post that SentStamp posts to an account itself, or one that is going out or went out, where
-- changing the media here would not match what is sent. The child-consent rule is the same as everywhere.

create function desk_add_video(
  p_actor uuid, p_workspace_id uuid, p_asset_id uuid, p_key text, p_mime text, p_bytes bigint,
  p_width integer, p_height integer, p_duration_ms integer, p_checksum text, p_alt text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if p_mime not in ('video/mp4', 'video/quicktime', 'video/webm') then raise exception 'not_a_video'; end if;
  if coalesce(p_bytes, 0) < 1 or p_bytes > 52428800 then raise exception 'video_too_big'; end if;
  if coalesce(trim(p_alt), '') = '' or length(p_alt) > 1000 then raise exception 'alt_text_needed'; end if;
  -- Exactly ws/<business>/originals/<asset>/<name>.<ext>, the path the route makes: no other folder, no '..'.
  if p_key !~ ('^ws/' || p_workspace_id || '/originals/' || p_asset_id || '/[a-z0-9-]{1,60}\.(mp4|mov|webm)$') then raise exception 'bad_key'; end if;
  insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, duration_ms, bytes, alt_text, source)
    values (p_asset_id, p_workspace_id, p_key, p_checksum, p_mime, p_width, p_height, p_duration_ms, p_bytes, trim(p_alt), 'imported');
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'agent', p_actor, 'media.desk_video', 'media_asset', p_asset_id,
      jsonb_build_object('key', p_key, 'mime', p_mime, 'bytes', p_bytes)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function desk_add_video(uuid, uuid, uuid, text, text, bigint, integer, integer, integer, text, text) from public, anon, authenticated;
grant execute on function desk_add_video(uuid, uuid, uuid, text, text, bigint, integer, integer, integer, text, text) to service_role;

create function set_post_media(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_media uuid[], p_child_ok boolean default false)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_media uuid[] := coalesce(p_media, '{}');
  v_n integer := cardinality(coalesce(p_media, '{}'));
  v_child boolean;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  perform 1 from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if v_n > 10 then raise exception 'too_many_photos'; end if;
  if v_n <> (select count(distinct m) from unnest(v_media) m)
     or v_n <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  if (select count(*) from media_assets where id = any(v_media) and mime like 'video/%') > 0 and v_n > 1 then
    raise exception 'one_video_alone';
  end if;
  if exists (select 1 from post_targets t join social_accounts a on a.id = t.account_id
             where t.post_id = p_post_id and t.status <> 'cancelled' and a.publish_mode <> 'assisted') then
    raise exception 'posts_itself';
  end if;
  if exists (select 1 from post_targets where post_id = p_post_id
             and status not in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk', 'cancelled')) then
    raise exception 'post_in_flight';
  end if;
  select require_child_consent into v_child from workspace_holds where workspace_id = p_workspace_id;
  if v_n > 0 and coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;

  delete from post_media where post_id = p_post_id;
  insert into post_media (post_id, asset_id, position)
    select p_post_id, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);
  if v_n > 0 and coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;
  update posts set updated_at = engine_now() where id = p_post_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.media', 'post', p_post_id,
      jsonb_build_object('media', to_jsonb(v_media), 'child_ok', case when v_n > 0 and coalesce(v_child, false) then true end)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function set_post_media(uuid, uuid, uuid, uuid[], boolean) from public, anon, authenticated;
grant execute on function set_post_media(uuid, uuid, uuid, uuid[], boolean) to service_role;
