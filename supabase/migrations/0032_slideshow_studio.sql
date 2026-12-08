-- Slideshow Studio (2026-11-29). A module of its own: brand brief, formats the owner adds,
-- slideshows and slides. Scheduling still creates an ordinary post, so the calendar, reminders
-- and the publishing engine are unchanged. TikTok photo posts SentStamp sends itself are allowed
-- here, beside the Bluesky and Threads photo posts the composer already allows.
--
-- Hand-posted accounts (the default, including TikTok before it is connected and Instagram)
-- keep the existing path: the owner is reminded and downloads the slides. That is the way a
-- slideshow goes out before TikTok's audit and domain check exist.

create table slideshow_brands (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  product_name text not null default '',
  product_url text,
  description text not null default '',
  voice text not null default '',
  audience text not null default '',
  niche text not null default '',
  image_policy text not null default 'real_photos' check (image_policy in ('real_photos', 'illustrated', 'generated_ok')),
  image_keywords text[] not null default '{}',
  plug_mode text not null default 'caption' check (plug_mode in ('none', 'caption', 'end_slide', 'both')),
  shows_children boolean not null default false,
  extra_banned text[] not null default '{}',
  updated_at timestamptz not null default now()
);

create table slideshow_formats (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  niche text not null,
  kind text not null,
  summary text not null default '',
  slide_roles jsonb not null,
  created_at timestamptz not null default now()
);
create index slideshow_formats_workspace on slideshow_formats (workspace_id, created_at desc);

create table slideshows (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  format_key text,
  format_name text not null default '',
  title text not null default '',
  hook text not null default '',
  caption text not null default '',
  hashtags text[] not null default '{}',
  aspect text not null default '9:16' check (aspect in ('9:16', '4:5')),
  status text not null default 'draft' check (status in ('draft', 'ready', 'scheduled')),
  post_id uuid references posts(id),
  revision integer not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index slideshows_workspace on slideshows (workspace_id, updated_at desc);

create table slideshow_slides (
  id uuid primary key default gen_random_uuid(),
  slideshow_id uuid not null references slideshows(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  position smallint not null,
  role text not null default 'point',
  body text not null default '',
  text_style text not null default 'outline' check (text_style in ('outline', 'shadow', 'plain')),
  text_color text not null default '#ffffff',
  align text not null default 'center' check (align in ('left', 'center')),
  y_percent smallint not null default 62,
  darken smallint not null default 28,
  image_source text not null default 'plate',
  image_credit text,
  plate_from text not null default '#1c1c1e',
  plate_to text not null default '#d8d6d0',
  media_asset_id uuid references media_assets(id),
  unique (slideshow_id, position)
);
create index slideshow_slides_show on slideshow_slides (slideshow_id, position);

alter table slideshow_brands enable row level security;
alter table slideshow_brands force row level security;
alter table slideshow_formats enable row level security;
alter table slideshow_formats force row level security;
alter table slideshows enable row level security;
alter table slideshows force row level security;
alter table slideshow_slides enable row level security;
alter table slideshow_slides force row level security;

create policy member_read on slideshow_brands for select to authenticated using (is_member(workspace_id));
create policy member_read on slideshow_formats for select to authenticated using (is_member(workspace_id));
create policy member_read on slideshows for select to authenticated using (is_member(workspace_id));
create policy member_read on slideshow_slides for select to authenticated using (is_member(workspace_id));

grant select on slideshow_brands, slideshow_formats, slideshows, slideshow_slides to authenticated;

-- Puts a slideshow on the calendar. Assisted accounts, and Bluesky or Threads accounts that
-- already post photos, go through create_post. A connected TikTok account can take a photo
-- carousel SentStamp sends itself: inbox draft or direct post, only after the owner consents.
create function slideshow_schedule_post(
  p_actor uuid, p_workspace_id uuid, p_slideshow_id uuid, p_caption text,
  p_scheduled_at timestamptz, p_tz text, p_targets jsonb, p_media uuid[], p_child_ok boolean default false,
  p_revision integer default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_show slideshows;
  v_n integer := cardinality(coalesce(p_media, '{}'));
  v_media uuid[] := coalesce(p_media, '{}');
  v_auto_tiktok integer := 0;
  v_other_auto integer := 0;
  v_blocked platform[];
  v_child boolean;
  v_post uuid;
  v_target uuid;
  v_status target_status;
  v_renditions jsonb;
  v_alts jsonb;
  v_overrides jsonb;
  v_disclosure jsonb;
  v_mode text;
  v_privacy text;
  v_type text;
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  -- Locked, so two presses of Schedule cannot both pass the check below and make two posts.
  select * into v_show from slideshows where id = p_slideshow_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_slideshow'; end if;
  if v_show.post_id is not null then raise exception 'already_scheduled'; end if;
  if p_revision is not null and v_show.revision <> p_revision then raise exception 'slideshow_changed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  if v_n < 1 or v_n > 10 then raise exception 'too_many_photos'; end if;
  if v_n <> (select count(distinct m) from unnest(v_media) m)
     or v_n <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;

  select blocked_platforms, require_child_consent into v_blocked, v_child from workspace_holds where workspace_id = p_workspace_id;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null for share;
    if a.id is null then raise exception 'unknown_account'; end if;
    -- handOnly: the caller (an agent) may only set a reminder, never a post that goes out by itself.
    if coalesce(t ->> 'handOnly', '') = 'true' and a.publish_mode = 'auto' and p_scheduled_at is not null then
      raise exception 'account_posts_itself';
    end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    if a.publish_mode = 'auto' and a.platform = 'tiktok' then v_auto_tiktok := v_auto_tiktok + 1;
    elsif a.publish_mode = 'auto' and a.platform not in ('bluesky', 'threads') then v_other_auto := v_other_auto + 1;
    end if;
  end loop;
  if v_other_auto > 0 then raise exception 'photos_hand_posted_only'; end if;

  if coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;

  if v_auto_tiktok = 0 then
    v_post := create_post(
      p_actor, p_workspace_id, coalesce(p_caption, ''), p_scheduled_at, p_tz,
      (select jsonb_agg(jsonb_build_object(
          'accountId', x ->> 'accountId',
          'postType', case
            when (select platform from social_accounts where id = (x ->> 'accountId')::uuid) = 'tiktok' then 'carousel'
            when v_n > 1 then 'carousel' else 'feed_image' end))
        from jsonb_array_elements(p_targets) x),
      v_media, coalesce(p_child_ok, false), false);
    update slideshows set post_id = v_post,
      status = case when p_scheduled_at is null then 'draft' else 'scheduled' end,
      caption = coalesce(p_caption, caption), updated_at = engine_now()
      where id = p_slideshow_id;
    return v_post;
  end if;

  if v_role not in ('owner', 'admin') then raise exception 'tiktok_owner'; end if;

  if exists (select 1 from media_assets where id = any(v_media) and mime not in ('image/jpeg', 'image/webp')) then
    raise exception 'photo_type_auto';
  end if;
  if exists (select 1 from media_assets where id = any(v_media) and (bytes is null or bytes > 20000000)) then
    raise exception 'photo_too_big_auto';
  end if;
  if exists (select 1 from media_assets where id = any(v_media)
             and (coalesce(width, 0) < 1 or coalesce(height, 0) < 1
                  or width::numeric / height < 0.25 or width::numeric / height > 4)) then
    raise exception 'photo_shape_auto';
  end if;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.platform = 'tiktok' and a.publish_mode = 'auto' then
      if coalesce(t ->> 'consentGiven', '') <> 'true' then raise exception 'tiktok_consent'; end if;
      v_mode := coalesce(t ->> 'postMode', 'MEDIA_UPLOAD');
      if v_mode not in ('MEDIA_UPLOAD', 'DIRECT_POST') then raise exception 'tiktok_mode'; end if;
      v_privacy := t ->> 'privacyLevel';
      if v_mode = 'DIRECT_POST' and coalesce(v_privacy, '') not in
         ('PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY') then
        raise exception 'tiktok_privacy';
      end if;
      if coalesce(t ->> 'brandedContent', '') = 'true' and v_privacy = 'SELF_ONLY' then raise exception 'tiktok_branded_private'; end if;
    end if;
  end loop;

  v_status := case when p_scheduled_at is null then 'draft'
                   when schedules_directly(v_role, p_workspace_id) then 'scheduled' else 'pending_approval' end;

  select jsonb_agg(jsonb_build_object('assetId', m.id, 'specKey', 'original', 'url', '', 'mime', m.mime,
           'width', m.width, 'height', m.height, 'bytes', m.bytes) order by u.o),
         jsonb_agg(coalesce(m.alt_text, '') order by u.o)
    into v_renditions, v_alts
    from unnest(v_media) with ordinality as u(id, o) join media_assets m on m.id = u.id;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  insert into post_media (post_id, asset_id, position)
    select v_post, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);

  if coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    v_mode := coalesce(t ->> 'postMode', 'MEDIA_UPLOAD');
    v_privacy := t ->> 'privacyLevel';
    v_type := case when a.platform = 'tiktok' then 'carousel' when v_n > 1 then 'carousel' else 'feed_image' end;
    v_disclosure := case when t ->> 'disclosureAigc' = 'true' then jsonb_build_object('is_aigc', true) else '{}'::jsonb end;
    v_overrides := jsonb_build_object('altText', v_alts);
    if a.platform = 'tiktok' and a.publish_mode = 'auto' then
      v_overrides := v_overrides || jsonb_build_object(
        'tiktokPostMode', v_mode,
        'consentGiven', true,
        'allowComment', (t ->> 'allowComment') = 'true',
        'yourBrand', (t ->> 'yourBrand') = 'true',
        'brandedContent', (t ->> 'brandedContent') = 'true',
        'commercialContent', ((t ->> 'yourBrand') = 'true' or (t ->> 'brandedContent') = 'true')
      );
      if v_mode = 'DIRECT_POST' then
        v_overrides := v_overrides || jsonb_build_object('privacyLevel', v_privacy);
      end if;
    end if;

    insert into post_targets (post_id, account_id, status, post_type, overrides, disclosure, due_at, media)
      values (v_post, a.id, v_status, v_type, v_overrides, v_disclosure, p_scheduled_at,
        case when a.publish_mode = 'auto' then v_renditions else '[]'::jsonb end)
      returning id into v_target;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_target, null, v_status, 'scheduled from Slideshow Studio', 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  update slideshows set post_id = v_post,
    status = case when v_status = 'draft' then 'draft' else 'scheduled' end,
    caption = coalesce(p_caption, caption), updated_at = engine_now()
    where id = p_slideshow_id;

  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'slideshow.schedule', 'post', v_post,
      jsonb_build_object('slideshow', p_slideshow_id, 'photos', v_n, 'tiktok_auto', v_auto_tiktok)
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

revoke all on function slideshow_schedule_post(uuid, uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, integer) from public, anon, authenticated;
grant execute on function slideshow_schedule_post(uuid, uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, integer) to service_role;

-- Connects a TikTok account so SentStamp can send photo slideshows. Unlike Threads, a waiting
-- photo post does not block this: photo posts are the point. The owner still approves each one.
create function connect_tiktok_account(
  p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_ciphertext text, p_token_expires_at timestamptz
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  select * into a from social_accounts where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  if a.platform <> 'tiktok' then raise exception 'platform_not_supported'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_tokens'; end if;
  insert into account_secrets (account_id, ciphertext) values (p_account_id, p_ciphertext)
    on conflict (account_id) do update set ciphertext = excluded.ciphertext, version = account_secrets.version + 1, updated_at = engine_now();
  update social_accounts set publish_mode = 'auto', token_ref = 'account_secrets:' || p_account_id,
    token_expires_at = p_token_expires_at, status = 'active'
    where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.connect', 'social_account', p_account_id,
      jsonb_build_object('publish_mode', a.publish_mode, 'platform', 'tiktok'), jsonb_build_object('publish_mode', 'auto')
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function connect_tiktok_account(uuid, uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function connect_tiktok_account(uuid, uuid, uuid, text, timestamptz) to service_role;

-- Saves a slideshow's slide order and text in one step. The order is unique per slideshow, so moving
-- slides one at a time would collide; here every slide first moves out of the way, then to its place,
-- and either all of it saves or none of it does. The list must name every slide of the slideshow once.
create function slideshow_save_slides(p_actor uuid, p_workspace_id uuid, p_slideshow_id uuid, p_slides jsonb,
  p_caption text default null, p_hashtags text[] default null, p_aspect text default null,
  p_revision integer default null) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_show slideshows;
  v_n integer;
  s jsonb;
  i integer := 0;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_show from slideshows where id = p_slideshow_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_slideshow'; end if;
  if v_show.post_id is not null then raise exception 'already_scheduled'; end if;
  if p_revision is not null and v_show.revision <> p_revision then raise exception 'slides_changed'; end if;
  if jsonb_typeof(p_slides) <> 'array' then raise exception 'bad_slides'; end if;
  select count(*) into v_n from slideshow_slides where slideshow_id = p_slideshow_id;
  if jsonb_array_length(p_slides) <> v_n
     or v_n <> (select count(distinct x ->> 'id') from jsonb_array_elements(p_slides) x
                 where (x ->> 'id') in (select id::text from slideshow_slides where slideshow_id = p_slideshow_id)) then
    raise exception 'slides_changed';
  end if;
  update slideshow_slides set position = position + 1000 where slideshow_id = p_slideshow_id;
  for s in select * from jsonb_array_elements(p_slides) loop
    update slideshow_slides set
      position = i,
      body = left(coalesce(s ->> 'text', ''), 280),
      text_style = case when s ->> 'style' in ('outline', 'shadow', 'plain') then s ->> 'style' else text_style end,
      text_color = case when coalesce(s ->> 'color', '') ~ '^#[0-9a-fA-F]{6}$' then s ->> 'color' else '#ffffff' end,
      align = case when s ->> 'align' in ('left', 'center') then s ->> 'align' else align end,
      y_percent = least(80, greatest(8, round(coalesce((s ->> 'y')::numeric, y_percent)))),
      darken = least(70, greatest(0, round(coalesce((s ->> 'darken')::numeric, darken))))
    where id = (s ->> 'id')::uuid and slideshow_id = p_slideshow_id;
    i := i + 1;
  end loop;
  update slideshows set
    caption = coalesce(left(p_caption, 4000), caption),
    hashtags = coalesce(p_hashtags[1:8], hashtags),
    aspect = case when p_aspect in ('9:16', '4:5') then p_aspect else aspect end,
    title = coalesce((select left(body, 80) from slideshow_slides where slideshow_id = p_slideshow_id and position = 0), title),
    hook = coalesce((select left(body, 200) from slideshow_slides where slideshow_id = p_slideshow_id and position = 0), hook),
    updated_at = engine_now()
  where id = p_slideshow_id;
  return (select revision from slideshows where id = p_slideshow_id);
end $$;

revoke all on function slideshow_save_slides(uuid, uuid, uuid, jsonb, text, text[], text, integer) from public, anon, authenticated;
grant execute on function slideshow_save_slides(uuid, uuid, uuid, jsonb, text, text[], text, integer) to service_role;

-- Every change to a slideshow's content counts up its revision, and nothing about a slideshow already on the
-- calendar can change. Scheduling passes the revision it rendered, so an edit that lands while the slides
-- are being drawn makes the schedule refuse instead of putting the old version on the calendar.
create function slideshow_slide_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_post uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    update slideshows set revision = revision + 1 where id = old.slideshow_id returning post_id into v_post;
    if v_post is not null then raise exception 'already_scheduled'; end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.slideshow_id <> old.slideshow_id) then
    update slideshows set revision = revision + 1 where id = new.slideshow_id returning post_id into v_post;
    if v_post is not null then raise exception 'already_scheduled'; end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger slideshow_slides_guard before insert or update or delete on slideshow_slides
  for each row execute function slideshow_slide_guard();

create function slideshow_content_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.caption, new.hashtags, new.aspect, new.title, new.hook) is distinct from (old.caption, old.hashtags, old.aspect, old.title, old.hook) then
    if old.post_id is not null then raise exception 'already_scheduled'; end if;
    new.revision := old.revision + 1;
  end if;
  return new;
end $$;
create trigger slideshows_content_guard before update on slideshows
  for each row execute function slideshow_content_guard();

-- Puts a picture on one slide, only if the slideshow is still the version the person was looking at.
-- Returns the new version number.
create function slideshow_set_picture(p_actor uuid, p_workspace_id uuid, p_slideshow_id uuid, p_slide_id uuid,
  p_asset_id uuid, p_source text, p_credit text, p_revision integer) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_show slideshows;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_show from slideshows where id = p_slideshow_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_slideshow'; end if;
  if v_show.post_id is not null then raise exception 'already_scheduled'; end if;
  if p_revision is null or v_show.revision <> p_revision then raise exception 'slides_changed'; end if;
  if p_asset_id is not null and not exists (select 1 from media_assets where id = p_asset_id and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  update slideshow_slides set media_asset_id = p_asset_id, image_source = p_source, image_credit = p_credit
    where id = p_slide_id and slideshow_id = p_slideshow_id;
  if not found then raise exception 'unknown_slide'; end if;
  return (select revision from slideshows where id = p_slideshow_id);
end $$;

revoke all on function slideshow_set_picture(uuid, uuid, uuid, uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function slideshow_set_picture(uuid, uuid, uuid, uuid, uuid, text, text, integer) to service_role;
