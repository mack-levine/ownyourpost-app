-- Migration 0051 (2026-12-14): Own Your Post posts Pins to Pinterest by itself, through Pinterest's API v5 and
-- its OAuth sign-in (docs/platforms/pinterest.md, re-read 2026-12-14).
--
-- 1. set_platform_app takes Pinterest's app ID and secret, entered once at /setup.
-- 2. connect_account accepts Pinterest.
-- 3. auto_media_type: an automatic Pinterest account carries one photo (JPEG or PNG, up to 20 MB) or one video
--    (MP4, MOV or M4V, 4 seconds to 15 minutes), posted as a Pin.
-- 4. create_post and revise_post keep what the person chose for each Pin: its board, title and link. Pinterest
--    allows scheduling only Pins the person chose one by one, so the pick (consentGiven) is recorded only with a
--    board chosen in the composer. A repeat's later copies, posts made through the API and slideshows carry no
--    board, so the check before posting holds them until a person opens them and picks one.
--
-- Nothing read from Pinterest is stored here: only the board's id, which posting needs.

create function pin_choices(p_platform platform, t jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case when p_platform::text <> 'pinterest' or coalesce(t ->> 'boardId', '') !~ '^[0-9]{1,30}$' then '{}'::jsonb
    else jsonb_strip_nulls(jsonb_build_object(
      'boardId', t ->> 'boardId',
      'title', nullif(left(btrim(coalesce(t ->> 'title', '')), 100), ''),
      'link', case when t ->> 'link' ~ '^https://\S+$' and length(t ->> 'link') <= 2048 then t ->> 'link' end,
      'consentGiven', true))
  end
$$;
revoke all on function pin_choices(platform, jsonb) from public, anon, authenticated;

-- Functions changed as text, so the rest of each stays exactly as it is.
do $do$
declare
  fn text;
  d text;
  eight constant text := $x$('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack')$x$;
  nine constant text := $x$('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack', 'pinterest')$x$;
  hand_posted constant text := $x$if v_p not in ('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack') then
    raise exception 'photos_hand_posted_only';
  end if;$x$;
  alts constant text := $x$      v_overrides := v_overrides || jsonb_build_object('altText', v_alts);$x$;
begin
  fn := 'public.set_platform_app(uuid,text,text,text)';
  d := pg_get_functiondef(fn::regprocedure);
  if position($x$p_provider not in ('threads', 'facebook')$x$ in d) = 0 then raise exception '% is not as migration 0045 left it', fn; end if;
  execute replace(d, $x$p_provider not in ('threads', 'facebook')$x$, $x$p_provider not in ('threads', 'facebook', 'pinterest')$x$);

  fn := 'public.connect_account(uuid,uuid,uuid,text,timestamptz)';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, 'a.platform::text not in ' || eight, ''))) / length('a.platform::text not in ' || eight) <> 1 then
    raise exception '% is not as migration 0041 left it', fn;
  end if;
  execute replace(d, 'a.platform::text not in ' || eight, 'a.platform::text not in ' || nine);

  fn := 'public.auto_media_type(platform,uuid[])';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, hand_posted, ''))) / length(hand_posted) <> 1 then
    raise exception '% is not as migration 0041 left it', fn;
  end if;
  execute replace(d, hand_posted, $x$if v_p not in ('bluesky', 'threads', 'instagram', 'facebook_page', 'mastodon', 'telegram', 'discord', 'slack', 'pinterest') then
    raise exception 'photos_hand_posted_only';
  end if;
  -- A Pin is one photo or one video. Organic carousels are not posted.
  if v_p = 'pinterest' then
    if v_n <> 1 then raise exception 'one_pin_item'; end if;
    select * into m from media_assets where id = p_media[1];
    if m.mime like 'video/%' then
      if m.mime not in ('video/mp4', 'video/quicktime', 'video/x-m4v') then raise exception 'video_type_auto'; end if;
      -- A video whose length was never read is let through; Pinterest checks it.
      if m.duration_ms is not null and (m.duration_ms < 4000 or m.duration_ms > 900000) then raise exception 'video_length_pinterest'; end if;
    elsif m.mime not in ('image/jpeg', 'image/png') then
      raise exception 'photo_type_auto';
    elsif m.bytes is null or m.bytes > 20000000 then
      raise exception 'photo_too_big_auto';
    end if;
    return 'pin';
  end if;$x$);

  foreach fn in array array[
    'public.create_post(uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,boolean)',
    'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, alts, ''))) / length(alts) <> 1 then
      raise exception '% is not as migration 0038 left it', fn;
    end if;
    execute replace(d, alts, $x$      v_overrides := v_overrides || jsonb_build_object('altText', v_alts) || pin_choices(a.platform, t);$x$);
  end loop;
end $do$;
