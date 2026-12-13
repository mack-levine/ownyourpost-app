-- api_list_accounts also says which business each account belongs to, so an agent can name the business
-- instead of guessing it from a handle. Same as 0042 plus 'business'; create or replace keeps the grants.
create or replace function api_list_accounts(p_key_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'business', w.name, 'platform', a.platform, 'handle', a.handle, 'name', a.display_name,
      'postedBy', case when a.publish_mode = 'auto' then 'sentstamp' else 'by_hand' end,
      'needsReconnect', a.status in ('needs_reauth', 'revoked')
    ) order by a.platform, a.handle)
    from social_accounts a join workspaces w on w.id = a.workspace_id
    where a.workspace_id = k.workspace_id and a.removed_at is null), '[]'::jsonb);
end $$;
