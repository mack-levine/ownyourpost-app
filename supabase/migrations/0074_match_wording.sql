-- Migration 0074 (2026-12-22): "Match the others" never overwrites a newer edit.
-- The post page works out the new words from the post as it read it, then saves the whole post. This saves only if
-- the post is still at the version that was read: the row is locked first, so an edit made in between is seen here.
-- 0073 belongs to Threads replies. Nothing else uses this function, and it changes no table.
create function revise_post_at_version(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_version integer, p_caption text, p_scheduled_at timestamptz,
  p_targets jsonb, p_media uuid[], p_child_ok boolean, p_parts jsonb
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_version integer;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select content_version into v_version from posts
    where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if p_version is distinct from v_version then raise exception 'post_changed'; end if;
  perform revise_post_with_threads(p_actor, p_workspace_id, p_post_id, p_caption, p_scheduled_at, p_targets, p_media, p_child_ok, p_parts);
end $$;
revoke all on function revise_post_at_version(uuid, uuid, uuid, integer, text, timestamptz, jsonb, uuid[], boolean, jsonb) from public, anon, authenticated;
grant execute on function revise_post_at_version(uuid, uuid, uuid, integer, text, timestamptz, jsonb, uuid[], boolean, jsonb) to service_role;
