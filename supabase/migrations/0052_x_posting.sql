-- Migration 0052 (2026-12-14): Own Your Post posts to X by itself, through X's official API (OAuth 2.0 with
-- PKCE, POST /2/tweets), once the owner approves it on X's own screen. Platform notes: docs/platforms/x.md.
--
-- 1. platform_apps takes provider 'x' and X's client ID, which is letters and digits, not Meta's numbers. set_x_app saves it,
--    operators only, like set_instagram_app.
-- 2. connect_account and slideshow_schedule_post accept X accounts.
-- 3. auto_media_type says what an automatic X account may carry: words, 1 to 4 photos (JPEG, PNG or WebP,
--    5 MB each), one GIF on its own, or one MP4 video of 0.5 seconds to 20 minutes, at most 1280x1024, between 1:3 and 3:1.
-- 4. X charges for every post from the X app's prepaid credit, and X's console has its own spending limit; those
--    are the main guard. This site can add a monthly cap (calendar month, UTC) in engine_config
--    'x_monthly_post_cap': no row or blank means no limit, a number caps it, and 0 switches X posting off.
--    engine_x_reserve_post counts every post (with or without a cap, so one can be set later) before any X call;
--    engine_x_release_post gives it back when nothing reached X. This migration sets no cap.
--
-- Functions changed as text replace one marker each, so lists other migrations widened stay as they are.

alter table platform_apps drop constraint if exists platform_apps_provider_check;
alter table platform_apps add constraint platform_apps_provider_check check (provider ~ '^[a-z_]{3,30}$' or provider = 'x');
alter table platform_apps drop constraint if exists platform_apps_app_id_check;
alter table platform_apps add constraint platform_apps_app_id_check
  check (app_id ~ '^[0-9]{5,25}$'
    -- Google's client ID for YouTube, from migration 0050, which runs first.
    or (provider = 'youtube' and app_id ~ '^[0-9]{5,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$')
    or (provider = 'x' and app_id ~ '^[A-Za-z0-9_-]{10,100}$'));

create function set_x_app(p_actor uuid, p_client_id text, p_ciphertext text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if coalesce(p_client_id, '') !~ '^[A-Za-z0-9_-]{10,100}$' then raise exception 'bad_app_id'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_secret'; end if;
  insert into platform_apps (provider, app_id, secret_ciphertext, updated_by, updated_at)
    values ('x', p_client_id, p_ciphertext, p_actor, engine_now())
    on conflict (provider) do update set app_id = excluded.app_id, secret_ciphertext = excluded.secret_ciphertext,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end $$;

do $do$
declare
  fn text;
  d text;
  marker constant text := 'a.platform::text not in (';
  media_marker constant text := '  if v_p not in (';
begin
  foreach fn in array array[
    'public.connect_account(uuid,uuid,uuid,text,timestamptz)',
    'public.slideshow_schedule_post(uuid,uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,integer)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, marker, ''))) / length(marker) <> 1 then raise exception '% is not as migration 0041 left it', fn; end if;
    execute replace(d, marker, marker || $x$'x', $x$);
  end loop;

  fn := 'public.auto_media_type(platform,uuid[])';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, media_marker, ''))) / length(media_marker) <> 1 then raise exception '% is not as migration 0041 left it', fn; end if;
  execute replace(d, media_marker, $x$  if v_p = 'x' then
    if exists (select 1 from media_assets where id = any(p_media) and mime like 'video/%') then
      select * into m from media_assets where id = p_media[1];
      -- A length or size that was never read is let through; X checks it.
      if v_n > 1 or m.mime <> 'video/mp4'
         or (m.duration_ms is not null and (m.duration_ms < 500 or m.duration_ms > 1200000))
         or (m.width is not null and m.height is not null and (m.width < 32 or m.height < 32 or m.width > 1280 or m.height > 1024
             or m.width::numeric / m.height < 1 / 3.0 or m.width::numeric / m.height > 3)) then
        raise exception 'x_video_auto';
      end if;
      return 'video';
    end if;
    if v_n > 4 or (v_n > 1 and exists (select 1 from media_assets where id = any(p_media) and mime = 'image/gif'))
       or exists (select 1 from media_assets where id = any(p_media)
        and (not (mime = any(array['image/jpeg', 'image/png', 'image/gif', 'image/webp'])) or bytes is null or bytes > 5000000
             or coalesce(width, 0) < 1 or coalesce(height, 0) < 1 or width::numeric / height < 0.1 or width::numeric / height > 10)) then
      raise exception 'x_photos_auto';
    end if;
    return 'feed_image';
  end if;
$x$ || media_marker);
end $do$;

-- ---------- The monthly X post cap ----------
-- The count lives in engine_config 'x_posts_used' as 'YYYY-MM|n'; a new month starts again at 0.
create function engine_x_reserve_post() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_month text := to_char(engine_now() at time zone 'UTC', 'YYYY-MM');
  v_cap integer; -- null: no limit
  v_used integer := 0;
  v_row text;
begin
  -- Unset or blank: no limit. A number caps it (0 is off). Anything else is read as 0, the safe side.
  select case when value is null or value ~ '^\s*$' then null
              when value ~ '^\s*[0-9]{1,7}\s*$' then trim(value)::integer else 0 end into v_cap
    from engine_config where key = 'x_monthly_post_cap';
  insert into engine_config (key, value) values ('x_posts_used', v_month || '|0') on conflict (key) do nothing;
  select value into v_row from engine_config where key = 'x_posts_used' for update;
  if split_part(v_row, '|', 1) = v_month and split_part(v_row, '|', 2) ~ '^[0-9]+$' then v_used := split_part(v_row, '|', 2)::integer; end if;
  if v_used >= v_cap then return jsonb_build_object('ok', false, 'cap', v_cap, 'used', v_used); end if;
  update engine_config set value = v_month || '|' || (v_used + 1) where key = 'x_posts_used';
  return jsonb_build_object('ok', true, 'cap', v_cap, 'used', v_used + 1, 'month', v_month);
end $$;

-- Gives back a post reserved in p_month. A reservation from a month that has since ended is not given back,
-- so it can never free a slot in the new month.
create function engine_x_release_post(p_month text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update engine_config set value = p_month || '|' || (split_part(value, '|', 2)::integer - 1)
    where key = 'x_posts_used' and split_part(value, '|', 1) = p_month
      and split_part(value, '|', 2) ~ '^[0-9]+$' and split_part(value, '|', 2)::integer > 0;
end $$;

do $$
declare f text;
begin
  foreach f in array array['set_x_app(uuid,text,text)', 'engine_x_reserve_post()', 'engine_x_release_post(text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
