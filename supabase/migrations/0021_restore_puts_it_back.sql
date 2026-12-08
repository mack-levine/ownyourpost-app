-- Migration 0021 (2026-11-12): restoring a deleted post puts it back where it was.
--
-- Found by clicking through the live site. Deleting a post cancels every account still waiting, and a
-- cancelled row is final in the engine's state rules, so restore_post (migration 0017) could only bring the
-- post back as a cancelled post: the owner then had to start a new post from it. That is not what
-- "Restore" means to anyone.
--
-- Since migration 0018 a post may hold a fresh live row for an account beside its cancelled one. So restore
-- now adds a fresh row for each account the deletion cancelled, carrying the same wording, photos and post
-- type, in the state it was in:
--   * drafts come back as drafts;
--   * a post waiting for approval comes back waiting for approval;
--   * a scheduled post comes back scheduled at its time when the person restoring may schedule directly,
--     and waiting for approval otherwise;
--   * a row that needed a look or had not gone out comes back as a draft, so it cannot go out again
--     before someone has fixed it;
--   * if its time has passed, it comes back as a draft with no time, so nothing goes out by surprise.
-- An account comes back only if this deletion is what cancelled it. delete_post cancels the waiting rows
-- and stamps posts.deleted_at in one transaction, and engine_now() is the transaction's time, so those
-- rows' cancel time equals deleted_at exactly. An account taken off the post earlier, or cancelled by an
-- earlier deletion and left out of an earlier restore, stays off. An account that has since been removed
-- from the business, or whose platform is blocked there, is left out. The cancelled rows stay as history.
-- The engine's state rules are unchanged.
create or replace function restore_post(p_actor uuid, p_workspace_id uuid, p_post_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  v_direct boolean;
  v_late boolean;
  v_blocked platform[];
  v_status target_status;
  v_new uuid;
  v_back integer := 0;
  r record;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is not null for update;
  if not found then raise exception 'unknown_post'; end if;
  v_direct := schedules_directly(v_role, p_workspace_id);
  v_late := v_post.scheduled_at is not null and v_post.scheduled_at < engine_now() + interval '1 minute';
  select blocked_platforms into v_blocked from workspace_holds where workspace_id = p_workspace_id;

  update posts set deleted_at = null, deleted_by = null,
      scheduled_at = case when v_late then null else scheduled_at end, updated_at = engine_now()
    where id = p_post_id;

  -- The rows this deletion cancelled, and no others: cancelled with the reason delete_post gives, at the
  -- very time it stamped on the post. One per account (s.id only ever grows, so the newest wins a tie).
  for r in
    select t.account_id, t.post_type, t.overrides, t.media, t.disclosure, c.was
      from (
        select distinct on (pt.account_id) pt.id, s.from_status as was
          from post_targets pt
          join state_transitions s on s.target_id = pt.id and s.to_status = 'cancelled'
               and s.reason = 'post deleted' and s.at = v_post.deleted_at
         where pt.post_id = p_post_id and pt.status = 'cancelled'
         order by pt.account_id, s.id desc
      ) c
      join post_targets t on t.id = c.id
      join social_accounts a on a.id = t.account_id
     where a.removed_at is null and not (a.platform = any(coalesce(v_blocked, '{}')))
       and not exists (select 1 from post_targets l where l.post_id = p_post_id and l.account_id = t.account_id and l.status <> 'cancelled')
  loop
    v_status := case
      when v_post.scheduled_at is null or v_late or r.was in ('draft', 'at_risk', 'failed') then 'draft'
      when r.was = 'pending_approval' or not v_direct then 'pending_approval'
      else 'scheduled' end;
    insert into post_targets (post_id, account_id, status, post_type, overrides, due_at, media, disclosure)
      values (p_post_id, r.account_id, v_status, r.post_type, r.overrides,
        case when v_status = 'draft' then null else v_post.scheduled_at end, r.media, r.disclosure)
      returning id into v_new;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_new, null, v_status, 'post restored', 'user', p_actor, engine_now());
    v_back := v_back + 1;
  end loop;

  perform engine_refresh_post_status(p_post_id);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.restore', 'post', p_post_id,
      jsonb_build_object('accounts_back', v_back, 'time_kept', not v_late and v_post.scheduled_at is not null)
    from workspaces w where w.id = p_workspace_id;
end $$;
