-- Migration 0057 (2026-12-14): a published post can be taken down from one platform.
-- The published record (time, link, numbers) stays as it was; removed_at is a separate fact. An owner or admin
-- either deletes it through the platform's API (the web app, one click and a confirm per post) and then records
-- it here, or deletes it on the platform by hand and marks it as removed here.

alter table post_targets add column removed_at timestamptz;

-- Owners and admins only, on a published target of this business. Marking it twice changes nothing.
create function mark_target_removed(p_actor uuid, p_workspace_id uuid, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  cur post_targets;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  select t.* into cur from post_targets t join posts p on p.id = t.post_id
    where t.id = p_target and p.workspace_id = p_workspace_id for update of t;
  if not found then raise exception 'unknown_target'; end if;
  if cur.status <> 'published' then raise exception 'not_published'; end if;
  if cur.removed_at is not null then return; end if;
  update post_targets set removed_at = engine_now() where id = p_target;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.remove_from_platform', 'post_target', p_target,
      jsonb_build_object('platform_post_id', cur.platform_post_id, 'permalink', cur.permalink), jsonb_build_object('removed', true)
    from workspaces w where w.id = p_workspace_id;
end $$;
revoke all on function mark_target_removed(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function mark_target_removed(uuid, uuid, uuid) to service_role;

-- delete_post refused any post with a published target. A post whose published targets have all been removed
-- from their platforms can now be deleted; its published targets keep their record and are not cancelled.
-- Changed as text, so the rest of delete_post stays as 0017 wrote it.
do $do$
declare
  fn constant text := 'public.delete_post(uuid,uuid,uuid)';
  d text := pg_get_functiondef(fn::regprocedure);
  proof constant text := $x$status = 'published') then raise exception 'post_has_proof'$x$;
  loop_rows constant text := $x$where post_id = p_post_id and status <> 'cancelled' loop$x$;
begin
  if (length(d) - length(replace(d, proof, ''))) / length(proof) <> 1
    or (length(d) - length(replace(d, loop_rows, ''))) / length(loop_rows) <> 1 then
    raise exception '% is not as migration 0017 left it', fn;
  end if;
  d := replace(d, proof, $x$status = 'published' and removed_at is null) then raise exception 'post_has_proof'$x$);
  execute replace(d, loop_rows, $x$where post_id = p_post_id and status not in ('cancelled', 'published') loop$x$);
end $do$;
