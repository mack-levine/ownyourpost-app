-- Photos on posts, stored in Supabase Storage (2026-11-02). Free plan: 1 GB in all, 50 MB per file.
-- The browser shrinks each photo before upload, so a typical one is well under 2 MB.

alter table media_assets add column bytes bigint check (bytes > 0);

-- Private bucket: nothing is readable without a signed link the app makes after its own permission check,
-- so no storage policies are needed. The test database has no storage schema.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('media', 'media', false, 52428800,
      array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'])
    on conflict (id) do nothing;
  end if;
end $$;

-- create_post (as in 0009) gains photos (p_media, in order) and the child-consent check (p_child_ok).
-- Photos go only to hand-posted accounts for now: automatic posting needs platform-sized versions,
-- which need the render service. Where a business requires child consent, the person scheduling
-- confirms it and that is recorded on each photo.
drop function create_post(uuid, uuid, text, timestamptz, text, jsonb);

create function create_post(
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
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  if cardinality(v_media) > 10 then raise exception 'too_many_photos'; end if;
  if cardinality(v_media) <> (select count(distinct m) from unnest(v_media) m)
     or cardinality(v_media) <> (select count(*) from media_assets where id = any(v_media) and workspace_id = p_workspace_id) then
    raise exception 'unknown_photo';
  end if;
  select blocked_platforms, require_child_consent into v_blocked, v_child from workspace_holds where workspace_id = p_workspace_id;
  if cardinality(v_media) > 0 and coalesce(v_child, false) and not coalesce(p_child_ok, false)
     and exists (select 1 from media_assets where id = any(v_media) and child_consent_at is null) then
    raise exception 'child_consent_needed';
  end if;
  v_status := case when p_scheduled_at is null then 'draft'
                   when v_role in ('owner', 'admin') then 'scheduled' else 'pending_approval' end;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  insert into post_media (post_id, asset_id, position)
    select v_post, m, (o - 1)::smallint from unnest(v_media) with ordinality as u(m, o);
  if cardinality(v_media) > 0 and coalesce(v_child, false) then
    update media_assets set child_consent_by = p_actor, child_consent_at = engine_now()
      where id = any(v_media) and child_consent_at is null;
  end if;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id and removed_at is null;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    if cardinality(v_media) > 0 and a.publish_mode <> 'assisted' then raise exception 'photos_hand_posted_only'; end if;
    insert into post_targets (post_id, account_id, status, post_type, overrides, due_at)
      values (v_post, a.id, v_status, coalesce(t ->> 'postType', 'text'),
        case when t ->> 'caption' is null then '{}'::jsonb else jsonb_build_object('caption', t ->> 'caption') end,
        p_scheduled_at)
      returning id into v_target;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_target, null, v_status, 'created in the composer', 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.create', 'post', v_post,
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets), 'photos', cardinality(v_media),
        'child_ok', case when cardinality(v_media) > 0 and coalesce(v_child, false) then true end)
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

revoke all on function create_post(uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean) from public, anon, authenticated;
