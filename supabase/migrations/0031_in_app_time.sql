-- Migration 0031 (2026-11-13): change the time SentStamp shows for a post scheduled inside another app.
--
-- The owner moved a post that is scheduled inside Instagram and Meta Business Suite to another day. Such a post
-- cannot be moved in SentStamp (migration 0026: moving SentStamp's copy would not move the app's), so the
-- calendar would keep the old time. set_in_app_time records the new time after it was changed in the app.
-- It applies only to a post whose every account is scheduled in an app or cancelled: a post with an
-- account SentStamp still reminds about or posts is moved the normal way. Nothing is sent anywhere.
create function set_in_app_time(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_scheduled_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if p_scheduled_at is null then raise exception 'needs_time'; end if;
  if p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if not exists (select 1 from post_targets where post_id = p_post_id and status = 'cancelled' and scheduled_in_app is not null) then
    raise exception 'not_in_app';
  end if;
  if exists (select 1 from post_targets where post_id = p_post_id and status <> 'cancelled') then
    raise exception 'has_live_accounts';
  end if;
  update posts set scheduled_at = p_scheduled_at, updated_at = engine_now() where id = p_post_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.in_app_time', 'post', p_post_id,
      jsonb_build_object('scheduled_at', v_post.scheduled_at), jsonb_build_object('scheduled_at', p_scheduled_at)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function set_in_app_time(uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function set_in_app_time(uuid, uuid, uuid, timestamptz) to service_role;
