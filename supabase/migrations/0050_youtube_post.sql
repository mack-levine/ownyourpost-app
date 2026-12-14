-- Migration 0050 (2026-12-14): Own Your Post uploads videos to YouTube by itself, through the YouTube Data API
-- (videos.insert) after the owner signs in on Google's own screen. Notes: docs/platforms/youtube.md.
--
-- YouTube's developer policies (III.E.3.d, III.I.2) ask for the person's express consent before each upload.
-- So an automatic YouTube post never goes on the schedule by itself: a person approves that exact upload in
-- Own Your Post, and that approval is the consent.
--
-- 1. platform_apps takes Google's OAuth client ID, which is not numbers only. set_youtube_app saves it.
-- 2. connect_youtube_account switches a YouTube account to automatic.
-- 3. auto_media_type: an automatic YouTube account carries one video on its own.
-- 4. approve_youtube_post: a person approves a waiting YouTube post, choosing who can see it and whether it is
--    made for kids. The owner alone may say it has altered or synthetic content (off unless the owner says so).
-- 5. The hold, in one place for every path (composer, repeats, RSS, API keys, agents):
--    - create_post holds every post that has an automatic YouTube account, whoever wrote it;
--    - decide_post refuses to approve such a post without the YouTube choices (approve_youtube_post asks them);
--    - move_target sends an automatic YouTube account back to approval instead of the schedule when its
--      consent is missing;
--    - a trigger on post_targets keeps the consent only when approve_youtube_post wrote it and nothing about the
--      upload changed since, and never lets an automatic YouTube account be scheduled or published without it;
--    - a trigger on posts drops the consent when the words, the version or the time change.

-- ---------- 1. Google's client ID ----------
alter table platform_apps drop constraint platform_apps_app_id_check;
alter table platform_apps add constraint platform_apps_app_id_check check (
  app_id ~ '^[0-9]{5,25}$'
  or (provider = 'youtube' and app_id ~ '^[0-9]{5,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$'));

create function set_youtube_app(p_actor uuid, p_client_id text, p_ciphertext text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if coalesce(p_client_id, '') !~ '^[0-9]{5,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$' then raise exception 'bad_app_id'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_secret'; end if;
  insert into platform_apps (provider, app_id, secret_ciphertext, updated_by, updated_at)
    values ('youtube', p_client_id, p_ciphertext, p_actor, engine_now())
    on conflict (provider) do update set app_id = excluded.app_id, secret_ciphertext = excluded.secret_ciphertext,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end $$;

-- ---------- Which accounts the hold applies to ----------
create function youtube_auto_account(p_account uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from social_accounts where id = p_account and platform::text = 'youtube' and publish_mode = 'auto')
$$;

-- ---------- 2. Connecting ----------
-- Like connect_tiktok_account. A hand-posted account with posts already on their way is not switched: those
-- were never approved as uploads.
create function connect_youtube_account(
  p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_ciphertext text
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
  if a.platform::text <> 'youtube' then raise exception 'platform_not_supported'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_tokens'; end if;
  if a.publish_mode = 'assisted' and exists (
    select 1 from post_targets where account_id = p_account_id
      and status in ('pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner')
  ) then raise exception 'has_photo_posts'; end if;
  insert into account_secrets (account_id, ciphertext) values (p_account_id, p_ciphertext)
    on conflict (account_id) do update set ciphertext = excluded.ciphertext, version = account_secrets.version + 1, updated_at = engine_now();
  update social_accounts set publish_mode = 'auto', token_ref = 'account_secrets:' || p_account_id, token_expires_at = null, status = 'active'
    where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.connect', 'social_account', p_account_id,
      jsonb_build_object('publish_mode', a.publish_mode, 'platform', 'youtube'), jsonb_build_object('publish_mode', 'auto')
    from workspaces w where w.id = p_workspace_id;
end $$;

-- ---------- 3. What an automatic YouTube account carries ----------
-- One video on its own, as a plain video; YouTube decides itself whether it is a Short.
create function youtube_media_type(p_media uuid[]) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if cardinality(p_media) <> 1 or exists (select 1 from media_assets where id = any(p_media) and mime not like 'video/%') then
    raise exception 'youtube_one_video';
  end if;
  return 'video';
end $$;

-- ---------- The consent guard ----------
create function media_asset_ids(p_media jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(e -> 'assetId'), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(p_media) = 'array' then p_media else '[]'::jsonb end) e
$$;

create function youtube_consent_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k constant text[] := array['consentGiven', 'consentBy', 'consentVersion'];
  v_granting boolean := coalesce(current_setting('oyp.youtube_consent', true), '') = 'on';
begin
  if not youtube_auto_account(new.account_id) then return new; end if;
  new.overrides := coalesce(new.overrides, '{}'::jsonb);
  if not v_granting then
    if tg_op = 'INSERT' then
      new.overrides := new.overrides - k;
    elsif new.overrides -> 'consentGiven' is distinct from old.overrides -> 'consentGiven'
       or new.overrides -> 'consentBy' is distinct from old.overrides -> 'consentBy'
       or new.overrides -> 'consentVersion' is distinct from old.overrides -> 'consentVersion'
       or (new.overrides - k) is distinct from (coalesce(old.overrides, '{}'::jsonb) - k)
       or new.disclosure is distinct from old.disclosure
       or new.post_type is distinct from old.post_type
       or media_asset_ids(new.media) is distinct from media_asset_ids(old.media) then
      new.overrides := new.overrides - k;
    end if;
  end if;

  if coalesce(new.overrides ->> 'consentGiven', '') <> 'true' then
    if new.status in ('publishing', 'platform_processing', 'published') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
      raise exception 'youtube_consent_needed';
    end if;
    if new.status in ('approved', 'scheduled', 'at_risk') then
      if tg_op = 'UPDATE' and old.status <> 'pending_approval' then
        insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
          values (new.id, old.status, 'pending_approval', 'YouTube needs a person to approve this exact upload', 'system', null, engine_now());
      end if;
      new.status := 'pending_approval';
    end if;
  end if;
  return new;
end $$;

create trigger post_targets_youtube_consent before insert or update on post_targets
  for each row execute function youtube_consent_guard();

-- The words, the version or the time of the post changed: every automatic YouTube account on it waits for a
-- person again.
create function youtube_consent_on_post_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update post_targets set overrides = overrides - array['consentGiven', 'consentBy', 'consentVersion']
    where post_id = new.id and youtube_auto_account(account_id) and overrides ? 'consentGiven'
      and status in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner');
  if found then perform engine_refresh_post_status(new.id); end if;
  return null;
end $$;

create trigger posts_youtube_consent after update on posts
  for each row when (old.content_version is distinct from new.content_version or old.scheduled_at is distinct from new.scheduled_at
                     or old.base_caption is distinct from new.base_caption)
  execute function youtube_consent_on_post_change();

-- ---------- 4. A person approves a YouTube upload ----------
-- p_synthetic: the owner's answer to "altered or synthetic content"; null keeps what the owner said before.
create function approve_youtube_post(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_version integer,
  p_privacy text, p_made_for_kids boolean, p_synthetic boolean
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'approver') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  if p_privacy is null or p_privacy not in ('public', 'unlisted', 'private') then raise exception 'youtube_privacy'; end if;
  if p_made_for_kids is null then raise exception 'youtube_kids'; end if;
  if p_synthetic is not null and v_role <> 'owner' then raise exception 'synthetic_owner_only'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_post'; end if;
  if p_version is distinct from v_post.content_version then raise exception 'post_changed'; end if;

  perform set_config('oyp.youtube_consent', 'on', true);
  update post_targets pt set
    overrides = coalesce(pt.overrides, '{}'::jsonb) || jsonb_build_object('privacyStatus', p_privacy, 'madeForKids', p_made_for_kids,
      'consentGiven', true, 'consentBy', p_actor, 'consentVersion', v_post.content_version),
    disclosure = case when p_synthetic is null then pt.disclosure
                      else coalesce(pt.disclosure, '{}'::jsonb) || jsonb_build_object('containsSyntheticMedia', p_synthetic) end
    where pt.post_id = p_post_id and pt.status = 'pending_approval' and youtube_auto_account(pt.account_id);
  perform set_config('oyp.youtube_consent', '', true);

  perform decide_post(p_actor, p_workspace_id, p_post_id, p_version, true, null);
end $$;

-- ---------- 5. create_post, decide_post, move_target and auto_media_type, changed as text ----------
do $do$
declare
  fn text;
  d text;
  hold_a constant text := $x$when coalesce(p_hold, false) then 'pending_approval'$x$;
  hold_b constant text := $x$when coalesce(p_hold, false) or exists (
                     select 1 from jsonb_array_elements(p_targets) x where youtube_auto_account((x ->> 'accountId')::uuid))
                     then 'pending_approval'$x$;
  version_a constant text := $x$if p_version is distinct from v_post.content_version then raise exception 'post_changed'; end if;$x$;
  version_b constant text := $x$if p_version is distinct from v_post.content_version then raise exception 'post_changed'; end if;
  if p_approve and exists (select 1 from post_targets pt where pt.post_id = p_post_id and pt.status = 'pending_approval'
       and youtube_auto_account(pt.account_id) and coalesce(pt.overrides ->> 'consentGiven', '') <> 'true') then
    raise exception 'youtube_choices_needed';
  end if;$x$;
  found_a constant text := $x$if not found then return false; end if;$x$;
  found_b constant text := $x$if not found then return false; end if;
  if p_to in ('approved', 'scheduled') and youtube_auto_account(cur.account_id)
     and coalesce(cur.overrides ->> 'consentGiven', '') <> 'true' then
    p_to := 'pending_approval';
  end if;$x$;
  begin_a constant text := $x$begin
  if v_p not in ($x$;
  begin_b constant text := $x$begin
  if v_p = 'youtube' then return youtube_media_type(p_media); end if;
  if v_p not in ($x$;
  once constant text := 'select (length($1) - length(replace($1, $2, ''''))) / length($2)';
  n integer;
begin
  fn := 'public.create_post(uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,boolean)';
  d := pg_get_functiondef(fn::regprocedure);
  execute once into n using d, hold_a;
  if n <> 1 then raise exception '% is not as migration 0017 left it', fn; end if;
  execute replace(d, hold_a, hold_b);

  fn := 'public.decide_post(uuid,uuid,uuid,integer,boolean,text)';
  d := pg_get_functiondef(fn::regprocedure);
  execute once into n using d, version_a;
  if n <> 1 then raise exception '% is not as migration 0026 left it', fn; end if;
  execute replace(d, version_a, version_b);

  fn := 'public.move_target(uuid,target_status,jsonb,text,uuid)';
  d := pg_get_functiondef(fn::regprocedure);
  execute once into n using d, found_a;
  if n <> 1 then raise exception '% is not as migration 0020 left it', fn; end if;
  execute replace(d, found_a, found_b);

  fn := 'public.auto_media_type(platform,uuid[])';
  d := pg_get_functiondef(fn::regprocedure);
  execute once into n using d, begin_a;
  if n <> 1 then raise exception '% is not as migration 0041 left it', fn; end if;
  execute replace(d, begin_a, begin_b);
end $do$;

do $$
declare f text;
begin
  foreach f in array array[
    'set_youtube_app(uuid,text,text)', 'youtube_auto_account(uuid)', 'connect_youtube_account(uuid,uuid,uuid,text)',
    'youtube_media_type(uuid[])', 'approve_youtube_post(uuid,uuid,uuid,integer,text,boolean,boolean)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  revoke all on function youtube_consent_guard() from public, anon, authenticated;
  revoke all on function youtube_consent_on_post_change() from public, anon, authenticated;
end $$;
