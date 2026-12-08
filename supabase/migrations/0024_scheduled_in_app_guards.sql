-- mark_scheduled_in_app (0023), tightened: only a reminder-style ('assisted') account on a live, dated
-- post can be handed to the platform's own scheduler, and every hand-over is written to the audit log.
-- Locks follow remove_account_cancelling's order (account, then post, then target) so the two can't deadlock.
create or replace function mark_scheduled_in_app(p_actor uuid, p_target uuid, p_app text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_post posts;
  v_mode text;
  v_role member_role;
begin
  if coalesce(trim(p_app), '') = '' or length(trim(p_app)) > 60 then raise exception 'bad_app'; end if;
  select a.publish_mode::text into v_mode from post_targets t join social_accounts a on a.id = t.account_id
   where t.id = p_target for share of a;
  if not found then raise exception 'unknown_target'; end if;
  select p.* into v_post from post_targets t join posts p on p.id = t.post_id where t.id = p_target for update of p;
  v_role := actor_role(p_actor, v_post.workspace_id);
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if v_post.deleted_at is not null then raise exception 'post_deleted'; end if;
  if v_post.scheduled_at is null then raise exception 'post_has_no_time'; end if;
  if v_mode is distinct from 'assisted' then raise exception 'not_a_reminder_account'; end if;
  if not move_target(p_target, 'cancelled', '{}'::jsonb,
                     format('replaced by a copy in %s''s own scheduler; it posts by itself, no reminder needed', trim(p_app)), p_actor) then
    return false;
  end if;
  update post_targets set scheduled_in_app = trim(p_app) where id = p_target;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, v_post.workspace_id, 'user', p_actor, 'target.scheduled_in_app', 'post_target', p_target,
      jsonb_build_object('app', trim(p_app), 'post_id', v_post.id)
    from workspaces w where w.id = v_post.workspace_id;
  return true;
end $$;

revoke all on function mark_scheduled_in_app(uuid, uuid, text) from public, anon, authenticated;
grant execute on function mark_scheduled_in_app(uuid, uuid, text) to service_role;
