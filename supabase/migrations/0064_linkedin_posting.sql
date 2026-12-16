-- Migration 0064 (2026-12-16): Own Your Post posts to a member's own LinkedIn profile by itself, through LinkedIn's
-- self-serve "Share on LinkedIn" product (w_member_social), once the member approves it on LinkedIn's own screen.
-- Platform notes: docs/platforms/linkedin.md.
--
-- 1. platform_apps takes provider 'linkedin' and LinkedIn's client ID (letters and digits). set_linkedin_app saves
--    it, operators only, like set_x_app.
-- 2. connect_account and slideshow_schedule_post accept LinkedIn accounts.
-- 3. auto_media_type says what an automatic LinkedIn account may carry: words, one photo (JPEG, PNG or GIF,
--    up to 10 MB and under 36,152,320 pixels), or one MP4 video (3 seconds to 30 minutes, up to 50 MB, Own Your
--    Post's own upload limit). Several photos in one post are not sent: the self-serve guide shows one item.
--
-- LinkedIn gives self-serve apps no refresh token: the sign-in lasts 60 days and its end date is saved as the
-- account's token_expires_at, so the usual "connection expiring" alert reminds the owner to connect again.
-- Functions changed as text replace one marker each, so lists other migrations widened stay as they are.

alter table platform_apps drop constraint if exists platform_apps_app_id_check;
alter table platform_apps add constraint platform_apps_app_id_check
  check (app_id ~ '^[0-9]{5,25}$'
    -- Google's client ID for YouTube, from migration 0050.
    or (provider = 'youtube' and app_id ~ '^[0-9]{5,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$')
    or (provider = 'x' and app_id ~ '^[A-Za-z0-9_-]{10,100}$')
    or (provider = 'linkedin' and app_id ~ '^[A-Za-z0-9]{8,40}$'));

create function set_linkedin_app(p_actor uuid, p_client_id text, p_ciphertext text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if coalesce(p_client_id, '') !~ '^[A-Za-z0-9]{8,40}$' then raise exception 'bad_app_id'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_secret'; end if;
  insert into platform_apps (provider, app_id, secret_ciphertext, updated_by, updated_at)
    values ('linkedin', p_client_id, p_ciphertext, p_actor, engine_now())
    on conflict (provider) do update set app_id = excluded.app_id, secret_ciphertext = excluded.secret_ciphertext,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end $$;
revoke all on function set_linkedin_app(uuid, text, text) from public, anon, authenticated;
grant execute on function set_linkedin_app(uuid, text, text) to service_role;

do $do$
declare
  fn text;
  d text;
  marker constant text := 'a.platform::text not in (';
  media_marker constant text := '  if v_p = ''x'' then';
begin
  foreach fn in array array[
    'public.connect_account(uuid,uuid,uuid,text,timestamptz)',
    'public.slideshow_schedule_post(uuid,uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,integer)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    if (length(d) - length(replace(d, marker, ''))) / length(marker) <> 1 then raise exception '% is not as migration 0052 left it', fn; end if;
    execute replace(d, marker, marker || $x$'linkedin', $x$);
  end loop;

  fn := 'public.auto_media_type(platform,uuid[])';
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, media_marker, ''))) / length(media_marker) <> 1 then raise exception '% is not as migration 0052 left it', fn; end if;
  execute replace(d, media_marker, $x$  if v_p = 'linkedin' then
    if v_n > 1 then raise exception 'linkedin_one_item'; end if;
    select * into m from media_assets where id = p_media[1];
    if m.mime like 'video/%' then
      -- A length that was never read is let through; LinkedIn checks it.
      if m.mime <> 'video/mp4' or m.bytes is null or m.bytes > 52428800
         or (m.duration_ms is not null and (m.duration_ms < 3000 or m.duration_ms > 1800000)) then
        raise exception 'linkedin_video_auto';
      end if;
      return 'video';
    end if;
    if not (m.mime = any(array['image/jpeg', 'image/png', 'image/gif'])) or m.bytes is null or m.bytes > 10000000
       or coalesce(m.width, 0) < 1 or coalesce(m.height, 0) < 1 or m.width::bigint * m.height >= 36152320 then
      raise exception 'linkedin_photo_auto';
    end if;
    return 'feed_image';
  end if;
$x$ || media_marker);
end $do$;

-- ---------- One LinkedIn member, one account per business ----------
-- LinkedIn shares no profile address with a self-serve app, so the handle typed when linking cannot be checked
-- against the member who approves. Without this, two LinkedIn accounts in one business could both sign in as
-- the same member and one post would go out twice. The member's id (from /v2/userinfo) is kept on the account,
-- and a second live account in the same business with the same member is refused. The same member may still be
-- linked in several businesses: a post goes to one business only.
alter table social_accounts add column if not exists platform_member_id text;
create unique index if not exists social_accounts_one_member_per_business
  on social_accounts (workspace_id, platform, platform_member_id)
  where removed_at is null and platform_member_id is not null;

create function connect_linkedin_account(p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_ciphertext text,
                                         p_token_expires_at timestamptz, p_member_id text) returns void
language plpgsql security definer set search_path = public as $$
declare a social_accounts;
begin
  if coalesce(p_member_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'bad_member'; end if;
  select * into a from social_accounts where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  if a.platform::text <> 'linkedin' then raise exception 'platform_not_supported'; end if;
  -- An account is never moved to another member while it is automatic, or while any of its posts is not yet
  -- published or cancelled: those posts would go out on someone else's profile once it is automatic again
  -- (going back to posting by hand keeps waiting posts, and a failed one can be retried). With none left, the
  -- account may be connected as whoever approves.
  if a.platform_member_id is not null and a.platform_member_id <> p_member_id then
    if a.publish_mode <> 'assisted' then raise exception 'other_member'; end if;
    if exists (select 1 from post_targets pt where pt.account_id = p_account_id and pt.status not in ('published', 'cancelled')) then
      raise exception 'other_member_posts_waiting';
    end if;
  end if;
  if exists (select 1 from social_accounts s where s.workspace_id = p_workspace_id and s.platform = a.platform
             and s.removed_at is null and s.id <> p_account_id and s.platform_member_id = p_member_id) then
    raise exception 'member_taken';
  end if;
  -- Checks who may connect, and whether hand-posted photo posts are waiting, then saves the sign-in.
  perform connect_account(p_actor, p_workspace_id, p_account_id, p_ciphertext, p_token_expires_at);
  update social_accounts set platform_member_id = p_member_id where id = p_account_id;
end $$;
revoke all on function connect_linkedin_account(uuid, uuid, uuid, text, timestamptz, text) from public, anon, authenticated;
grant execute on function connect_linkedin_account(uuid, uuid, uuid, text, timestamptz, text) to service_role;
