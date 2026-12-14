-- "On for new posts": an owner or admin marks accounts that every new post in the business starts with ticked.
-- The composer reads it; a single post can still untick any of them. Editing a saved post ignores it.

alter table social_accounts add column crosspost_default boolean not null default false;
grant select (crosspost_default) on social_accounts to authenticated;

-- Owners and admins only, on an account of this business that has not been removed.
create function set_account_crosspost_default(p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_before boolean;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if p_on is null then raise exception 'bad_value'; end if;
  select crosspost_default into v_before from social_accounts
    where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  update social_accounts set crosspost_default = p_on where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.crosspost_default', 'social_account', p_account_id,
      jsonb_build_object('crosspost_default', v_before), jsonb_build_object('crosspost_default', p_on)
    from workspaces w where w.id = p_workspace_id;
end $$;
revoke all on function set_account_crosspost_default(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function set_account_crosspost_default(uuid, uuid, uuid, boolean) to service_role;
