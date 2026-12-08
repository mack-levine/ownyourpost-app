-- Migration 0041 (2026-12-02): SentStamp posts to Mastodon, Telegram, Discord and Slack by itself, through
-- each platform's official API, none of which needs an app review (The owner approved closing this gap with Postiz).
--
-- 1. Four new platforms.
-- 2. platform_label names them.
-- 3. A Mastodon handle is the whole address, name@server, so add_assisted_account takes one there.
-- 4. connect_account accepts the four.
-- 5. auto_media_type says what each may carry: words, photos, or one video on its own. Limits from
--    docs/platforms/mastodon.md, telegram.md, discord.md and slack.md (read 2026-12-02).
-- 6. Slideshows may be scheduled to automatic accounts on the four.
-- 7. mastodon_apps keeps SentStamp's registration on each Mastodon server (one per server and return
--    address), with its secret sealed by the app, like platform_apps. Service role only.
--
-- The new platform values are added here and used only inside PL/pgSQL bodies, which read them when they
-- run, never while this migration's transaction is open.

alter type platform add value if not exists 'mastodon';
alter type platform add value if not exists 'telegram';
alter type platform add value if not exists 'discord';
alter type platform add value if not exists 'slack';

-- Compared as text, so this does not use the new values before they are committed.
create or replace function platform_label(p platform) returns text
language sql immutable set search_path = public as $$
  select case p::text when 'instagram' then 'Instagram' when 'facebook_page' then 'Facebook Page' when 'threads' then 'Threads'
    when 'tiktok' then 'TikTok' when 'youtube' then 'YouTube' when 'pinterest' then 'Pinterest' when 'linkedin' then 'LinkedIn'
    when 'x' then 'X' when 'bluesky' then 'Bluesky' when 'google_business' then 'Google Business Profile'
    when 'mastodon' then 'Mastodon' when 'telegram' then 'Telegram' when 'discord' then 'Discord' when 'slack' then 'Slack' end
$$;

create or replace function auto_media_type(p_platform platform, p_media uuid[]) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  v_p text := p_platform::text;
  v_n integer := cardinality(p_media);
  v_videos integer;
  v_min numeric;
  v_max numeric;
  v_bytes bigint;
  v_mimes text[];
  m media_assets;
begin
  if v_p not in ('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack') then
    raise exception 'photos_hand_posted_only';
  end if;
  select count(*) into v_videos from media_assets where id = any(p_media) and mime like 'video/%';

  if v_videos > 0 and v_p in ('instagram', 'facebook_page') then
    if v_n > 1 then raise exception 'one_video_alone'; end if;
    select * into m from media_assets where id = p_media[1];
    if m.mime <> 'video/mp4' and not (v_p = 'instagram' and m.mime = 'video/quicktime') then raise exception 'video_type_auto'; end if;
    -- A video whose length was never read is let through; the platform checks it.
    if m.duration_ms is not null and (m.duration_ms < 3000
       or m.duration_ms > case when v_p = 'instagram' then 900000 else 90000 end) then
      raise exception 'video_length_auto';
    end if;
    if v_p = 'facebook_page' and (coalesce(m.width, 0) < 540 or coalesce(m.height, 0) < 1
       or abs(m.width::numeric / m.height - 0.5625) > 0.0057) then
      raise exception 'video_shape_auto';
    end if;
    return 'reel_short';
  end if;

  -- One video on its own, posted as a plain video. Sizes: Telegram 50 MB by upload, Discord 20 MiB, Mastodon
  -- 103,809,024 bytes (mastodon.social), Slack not stated, so SentStamp's own 50 MB upload limit.
  if v_videos > 0 and v_p in ('mastodon', 'telegram', 'discord', 'slack') then
    if v_n > 1 then raise exception 'one_video_alone'; end if;
    select * into m from media_assets where id = p_media[1];
    if not (m.mime = any(case v_p when 'telegram' then array['video/mp4']
                                  when 'slack' then array['video/mp4', 'video/quicktime']
                                  else array['video/mp4', 'video/quicktime', 'video/webm'] end)) then
      raise exception 'video_type_auto';
    end if;
    -- The CASE is in brackets: inside an IF, PL/pgSQL would otherwise end the condition at its first THEN.
    if m.bytes is null or m.bytes > (case v_p when 'telegram' then 50000000 when 'discord' then 20971520
                                              when 'mastodon' then 103809024 else 52428800 end) then
      raise exception 'video_too_big_auto';
    end if;
    return 'video';
  end if;

  if v_p = 'bluesky' and v_n > 4 then raise exception 'too_many_photos_bluesky'; end if;
  if (v_p = 'mastodon' and v_n > 4) or (v_p in ('telegram', 'discord', 'slack') and v_n > 10) then
    raise exception 'too_many_photos_auto';
  end if;
  v_mimes := case v_p when 'instagram' then array['image/jpeg']
                      when 'mastodon' then array['image/jpeg', 'image/png', 'image/gif', 'image/webp']
                      when 'discord' then array['image/jpeg', 'image/png', 'image/gif', 'image/webp']
                      when 'slack' then array['image/jpeg', 'image/png', 'image/gif']
                      else array['image/jpeg', 'image/png'] end;
  v_bytes := case v_p when 'instagram' then 8388608 when 'facebook_page' then 10000000 when 'mastodon' then 16777216
                      when 'telegram' then 10000000 when 'discord' then 20971520 when 'slack' then 52428800 else 1000000 end;
  v_min := case v_p when 'instagram' then 0.792 when 'facebook_page' then 0.25 when 'telegram' then 0.05 else 0.1 end;
  v_max := case v_p when 'instagram' then 1.929 when 'facebook_page' then 4 when 'telegram' then 20 else 10 end;
  if exists (select 1 from media_assets where id = any(p_media) and not (mime = any(v_mimes))) then
    if v_p = 'instagram' then raise exception 'photo_jpeg_instagram'; end if;
    raise exception 'photo_type_auto';
  end if;
  if exists (select 1 from media_assets where id = any(p_media) and (bytes is null or bytes > v_bytes)) then
    raise exception 'photo_too_big_auto';
  end if;
  -- Discord takes one request for the whole post; 25 MiB in all is from a summary of its docs (unverified).
  if v_p = 'discord' and (select coalesce(sum(bytes), 0) from media_assets where id = any(p_media)) > 26214400 then
    raise exception 'too_big_discord';
  end if;
  if exists (select 1 from media_assets where id = any(p_media)
             and (coalesce(width, 0) < 1 or coalesce(height, 0) < 1
                  or width::numeric / height < v_min or width::numeric / height > v_max
                  -- Telegram: "width and height must not exceed 10000 in total".
                  or (v_p = 'telegram' and width + height > 10000))) then
    if v_p = 'instagram' then raise exception 'photo_shape_instagram'; end if;
    raise exception 'photo_shape_auto';
  end if;
  return case when v_p in ('threads', 'instagram', 'facebook_page') and v_n > 1 then 'carousel' else 'feed_image' end;
end $$;
revoke all on function auto_media_type(platform, uuid[]) from public, anon, authenticated;

-- Functions changed as text, so the rest of each stays exactly as it is.
do $do$
declare
  fn text;
  d text;
  four constant text := $x$('bluesky', 'threads', 'instagram', 'facebook_page')$x$;
  eight constant text := $x$('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack')$x$;
  handle_rule constant text := $x$v_handle !~ '^[a-z0-9_.-]{1,100}$'$x$;
begin
  fn := 'public.add_assisted_account(uuid,uuid,platform,text)';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, handle_rule, ''))) / length(handle_rule) <> 1 then
    raise exception '% is not as migration 0012 left it', fn;
  end if;
  -- Mastodon: name@server, the server a host name with a dot. Everywhere else as before.
  execute replace(d, handle_rule, $x$v_handle !~ (case when p_platform::text = 'mastodon'
      then '^[a-z0-9_]{1,30}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'
      else '^[a-z0-9_.-]{1,100}$' end)$x$);

  foreach fn in array array[
    'public.connect_account(uuid,uuid,uuid,text,timestamptz)',
    'public.slideshow_schedule_post(uuid,uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,integer)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, 'a.platform not in ' || four, ''))) / length('a.platform not in ' || four) <> 1 then
      raise exception '% is not as migration 0038 left it', fn;
    end if;
    execute replace(d, 'a.platform not in ' || four, 'a.platform::text not in ' || eight);
  end loop;
end $do$;

-- ---------- SentStamp's registration on each Mastodon server ----------
create table mastodon_apps (
  host text not null check (host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$' and length(host) <= 253),
  redirect_uri text not null check (redirect_uri ~ '^https://' and length(redirect_uri) <= 500),
  client_id text not null check (client_id <> '' and length(client_id) <= 200),
  secret_ciphertext text not null check (secret_ciphertext <> ''),
  created_at timestamptz not null default now(),
  primary key (host, redirect_uri)
);
alter table mastodon_apps enable row level security;
alter table mastodon_apps force row level security;

create function engine_mastodon_app(p_host text, p_redirect_uri text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('client_id', client_id, 'secret_ciphertext', secret_ciphertext)
  from mastodon_apps where host = lower(p_host) and redirect_uri = p_redirect_uri
$$;

-- The first registration saved wins, so two owners connecting on the same server at once end up on one.
create function save_mastodon_app(p_host text, p_redirect_uri text, p_client_id text, p_ciphertext text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  insert into mastodon_apps (host, redirect_uri, client_id, secret_ciphertext)
    values (lower(p_host), p_redirect_uri, p_client_id, p_ciphertext)
    on conflict (host, redirect_uri) do nothing;
  return engine_mastodon_app(p_host, p_redirect_uri);
end $$;

-- A saved registration that can no longer be opened (the sealing key changed) is replaced, but only if it is
-- still the one that was read, so a registration someone saved a moment ago is kept.
create function replace_mastodon_app(p_host text, p_redirect_uri text, p_client_id text, p_ciphertext text, p_old_ciphertext text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update mastodon_apps set client_id = p_client_id, secret_ciphertext = p_ciphertext, created_at = now()
    where host = lower(p_host) and redirect_uri = p_redirect_uri and secret_ciphertext = p_old_ciphertext;
  return engine_mastodon_app(p_host, p_redirect_uri);
end $$;

do $$
declare f text;
begin
  foreach f in array array['engine_mastodon_app(text,text)', 'save_mastodon_app(text,text,text,text)', 'replace_mastodon_app(text,text,text,text,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
