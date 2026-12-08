-- Migration 0038 (2026-12-02): SentStamp posts to Instagram and Facebook Pages by itself, once the owner
-- approves it on Instagram's or Facebook's own screen (The owner: "Yes, build it").
--
-- 1. set_platform_app takes SentStamp's Instagram and Facebook app credentials as well as Threads'.
-- 2. connect_account accepts Instagram and Facebook Page accounts. The rule that an account with photo or
--    video posts waiting for hand-posting is not switched over stays, but only for a switch: an account that
--    is already automatic and lost its sign-in can be connected again with such posts waiting.
-- 3. What an automatic account may carry is decided in one place, auto_media_type, per platform. Bluesky and
--    Threads are as before (photos only). Instagram: 1 to 10 JPEG photos between 4:5 and 1.91:1, or one MP4
--    or MOV Reel of 3 seconds to 15 minutes. Facebook: 1 to 10 JPEG or PNG photos, or one upright 9:16 MP4
--    Reel of 3 to 90 seconds. Limits: docs/platforms/instagram.md and facebook-pages.md, re-read 2026-12-02.
-- 4. A video's length goes along with its other details, so pre-flight can check it.
-- 5. Slideshows may be scheduled to automatic Instagram and Facebook accounts through the same rules.
-- 6. forget_account_secret deletes a saved sign-in only if it is still the one that was read, so a removal
--    request cannot delete a sign-in someone else made a moment later.

create function auto_media_type(p_platform platform, p_media uuid[]) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_n integer := cardinality(p_media);
  v_videos integer;
  v_min numeric;
  v_max numeric;
  v_bytes bigint;
  v_mimes text[];
  m media_assets;
begin
  if p_platform not in ('bluesky', 'threads', 'instagram', 'facebook_page') then raise exception 'photos_hand_posted_only'; end if;
  select count(*) into v_videos from media_assets where id = any(p_media) and mime like 'video/%';

  if v_videos > 0 and p_platform in ('instagram', 'facebook_page') then
    if v_n > 1 then raise exception 'one_video_alone'; end if;
    select * into m from media_assets where id = p_media[1];
    if m.mime <> 'video/mp4' and not (p_platform = 'instagram' and m.mime = 'video/quicktime') then raise exception 'video_type_auto'; end if;
    -- A video whose length was never read is let through; the platform checks it.
    if m.duration_ms is not null and (m.duration_ms < 3000
       or m.duration_ms > case when p_platform = 'instagram' then 900000 else 90000 end) then
      raise exception 'video_length_auto';
    end if;
    if p_platform = 'facebook_page' and (coalesce(m.width, 0) < 540 or coalesce(m.height, 0) < 1
       or abs(m.width::numeric / m.height - 0.5625) > 0.0057) then
      raise exception 'video_shape_auto';
    end if;
    return 'reel_short';
  end if;

  if p_platform = 'bluesky' and v_n > 4 then raise exception 'too_many_photos_bluesky'; end if;
  v_mimes := case p_platform when 'instagram' then array['image/jpeg'] else array['image/jpeg', 'image/png'] end;
  v_bytes := case p_platform when 'instagram' then 8388608 when 'facebook_page' then 10000000 else 1000000 end;
  v_min := case p_platform when 'instagram' then 0.792 when 'facebook_page' then 0.25 else 0.1 end;
  v_max := case p_platform when 'instagram' then 1.929 when 'facebook_page' then 4 else 10 end;
  if exists (select 1 from media_assets where id = any(p_media) and not (mime = any(v_mimes))) then
    if p_platform = 'instagram' then raise exception 'photo_jpeg_instagram'; end if;
    raise exception 'photo_type_auto';
  end if;
  if exists (select 1 from media_assets where id = any(p_media) and (bytes is null or bytes > v_bytes)) then
    raise exception 'photo_too_big_auto';
  end if;
  if exists (select 1 from media_assets where id = any(p_media)
             and (coalesce(width, 0) < 1 or coalesce(height, 0) < 1
                  or width::numeric / height < v_min or width::numeric / height > v_max)) then
    if p_platform = 'instagram' then raise exception 'photo_shape_instagram'; end if;
    raise exception 'photo_shape_auto';
  end if;
  return case when p_platform <> 'bluesky' and v_n > 1 then 'carousel' else 'feed_image' end;
end $$;
revoke all on function auto_media_type(platform, uuid[]) from public, anon, authenticated;

-- create_post and revise_post: the per-platform block becomes one call. Replaced as text, so the rest of each
-- function stays exactly as it is.
do $do$
declare
  fn text;
  d text;
  block constant text := $x$      if a.platform not in ('bluesky', 'threads') then raise exception 'photos_hand_posted_only'; end if;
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
      v_type := case when a.platform = 'threads' and v_n > 1 then 'carousel' else 'feed_image' end;$x$;
  rendition constant text := $x$'width', m.width, 'height', m.height, 'bytes', m.bytes)$x$;
  guard constant text := $x$if exists (
    select 1 from post_targets pt join post_media pm$x$;
  with_length constant text := $x$'width', m.width, 'height', m.height, 'bytes', m.bytes)
             || case when m.duration_ms is null then '{}'::jsonb else jsonb_build_object('durationMs', m.duration_ms) end$x$;
begin
  foreach fn in array array[
    'public.create_post(uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,boolean)',
    'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, block, ''))) / length(block) <> 1
       or (length(d) - length(replace(d, rendition, ''))) / length(rendition) <> 1 then
      raise exception '% is not as migration 0026 left it', fn;
    end if;
    execute replace(replace(d, block, '      v_type := auto_media_type(a.platform, v_media);'), rendition, with_length);
  end loop;

  fn := 'public.slideshow_schedule_post(uuid,uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,integer)';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, $x$a.publish_mode = 'auto' and a.platform not in ('bluesky', 'threads')$x$, '')))
       / length($x$a.publish_mode = 'auto' and a.platform not in ('bluesky', 'threads')$x$) <> 1
     or position($x$    v_overrides := jsonb_build_object('altText', v_alts);$x$ in d) = 0 then
    raise exception '% is not as migration 0032 left it', fn;
  end if;
  d := replace(d, $x$a.publish_mode = 'auto' and a.platform not in ('bluesky', 'threads')$x$,
                  $x$a.publish_mode = 'auto' and a.platform not in ('bluesky', 'threads', 'instagram', 'facebook_page')$x$);
  -- Alongside an automatic TikTok account the slideshow writes its own rows, so the same limits apply here.
  d := replace(d, $x$    v_overrides := jsonb_build_object('altText', v_alts);$x$,
                  $x$    if a.publish_mode = 'auto' and a.platform <> 'tiktok' then v_type := auto_media_type(a.platform, v_media); end if;
    v_overrides := jsonb_build_object('altText', v_alts);$x$);
  execute d;

  fn := 'public.set_platform_app(uuid,text,text,text)';
  d := pg_get_functiondef(fn::regprocedure);
  if position($x$p_provider not in ('threads')$x$ in d) = 0 then raise exception '% is not as migration 0014 left it', fn; end if;
  execute replace(d, $x$p_provider not in ('threads')$x$, $x$p_provider not in ('threads', 'instagram', 'facebook')$x$);

  fn := 'public.connect_account(uuid,uuid,uuid,text,timestamptz)';
  d := pg_get_functiondef(fn::regprocedure);
  if position($x$a.platform not in ('bluesky', 'threads')$x$ in d) = 0
     or (length(d) - length(replace(d, guard, ''))) / length(guard) <> 1 then raise exception '% is not as migration 0014 left it', fn; end if;
  d := replace(d, $x$a.platform not in ('bluesky', 'threads')$x$, $x$a.platform not in ('bluesky', 'threads', 'instagram', 'facebook_page')$x$);
  execute replace(d, guard, $x$if a.publish_mode = 'assisted' and exists (
    select 1 from post_targets pt join post_media pm$x$);
end $do$;

create function forget_account_secret(p_account_id uuid, p_ciphertext text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  -- The same lock connect_account takes, so a new sign-in cannot slip in between.
  perform 1 from social_accounts where id = p_account_id for update;
  delete from account_secrets where account_id = p_account_id and ciphertext = p_ciphertext;
  if not found then return false; end if;
  perform engine_set_account_status(p_account_id, 'needs_reauth', 'system', null);
  return true;
end $$;
revoke all on function forget_account_secret(uuid, text) from public, anon, authenticated;
grant execute on function forget_account_secret(uuid, text) to service_role;
