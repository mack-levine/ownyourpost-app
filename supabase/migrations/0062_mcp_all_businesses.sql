-- One app sign-in for more than one business (MCP at /mcp, migration 0046).
--
-- On /oauth/consent a person can now pick "All my businesses" as well as one business. The connection is still
-- API key rows with oauth_client_id set, now one row per business picked, all made in one step. So everything
-- that protects a business with a key still protects each business here: the owner-or-admin check on every call
-- (api_key_row), the owner-only rule, the 20-key cap, the audit log, and Revoke on that business's settings page,
-- which takes that one business out. Businesses the person joins later are not added: the app covers the
-- businesses picked when it was approved, until it is approved again.

-- One live connection per person per app per business. A new approval still replaces every earlier row.
drop index api_keys_one_live_oauth;
create unique index api_keys_one_live_oauth on api_keys (created_by, oauth_client_id, workspace_id)
  where revoked_at is null and oauth_client_id is not null;

-- A person approves an app for one or more businesses. Same rules per business as before (0046): an owner or
-- admin, only the owner where the business asks its owner to approve posts, at most 20 live keys. If any business
-- fails a rule, nothing changes. No one ever holds a key: key_sha256 is the hash of random text thrown away here.
create function api_oauth_connect_many(p_actor uuid, p_workspace_ids uuid[], p_client_id text, p_client_name text, p_scope text)
returns uuid[]
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_all uuid[];
  v_role member_role;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_old api_keys;
  v_label text := left('App: ' || coalesce(nullif(trim(regexp_replace(coalesce(p_client_name, ''), '[[:cntrl:]]', '', 'g')), ''), 'Connected app'), 60);
begin
  if coalesce(p_client_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'bad_client'; end if;
  if coalesce(p_scope, '') not in ('read', 'read_write') then raise exception 'bad_scope'; end if;
  if coalesce(cardinality(p_workspace_ids), 0) = 0 or array_position(p_workspace_ids, null) is not null then raise exception 'no_business'; end if;
  -- Sorted, so two approvals that share businesses lock them in the same order.
  select array_agg(distinct w order by w) into v_all from unnest(p_workspace_ids) w;
  if cardinality(v_all) > 100 then raise exception 'no_business'; end if;
  -- Two approvals of the same app by the same person at once: the second waits, then replaces the first.
  perform pg_advisory_xact_lock(hashtextextended('api_oauth_connect/' || p_actor::text || '/' || p_client_id, 0));

  foreach v_ws in array v_all loop
    perform 1 from workspace_holds where workspace_id = v_ws for share;
    select role into v_role from memberships where user_id = p_actor and workspace_id = v_ws for share;
    if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
    if v_role <> 'owner' and owner_must_approve(v_ws) then raise exception 'owner_only'; end if;
    perform 1 from workspaces where id = v_ws for update;
  end loop;

  for v_old in select * from api_keys where created_by = p_actor and oauth_client_id = p_client_id and revoked_at is null for update loop
    update api_keys set revoked_at = engine_now(), revoked_by = p_actor where id = v_old.id;
    insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
      select w.org_id, v_old.workspace_id, 'user', p_actor, 'api_key.revoke', 'api_key', v_old.id from workspaces w where w.id = v_old.workspace_id;
  end loop;

  foreach v_ws in array v_all loop
    if (select count(*) from api_keys where workspace_id = v_ws and revoked_at is null) >= 20 then raise exception 'too_many_keys'; end if;
    insert into api_keys (workspace_id, label, key_sha256, prefix, scope, created_by, oauth_client_id)
      values (v_ws, v_label, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'),
        'sst_app_', p_scope, p_actor, p_client_id) returning id into v_id;
    insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
      select w.org_id, v_ws, 'user', p_actor, 'api_key.create', 'api_key', v_id,
        jsonb_build_object('label', v_label, 'scope', p_scope, 'oauthClientId', p_client_id, 'businesses', cardinality(v_all))
      from workspaces w where w.id = v_ws;
    v_ids := v_ids || v_id;
  end loop;
  return v_ids;
end $$;

-- The one-business version stays for code deployed before this migration; the key hash it is given is not needed.
create or replace function api_oauth_connect(p_actor uuid, p_workspace_id uuid, p_client_id text, p_client_name text, p_scope text, p_key_sha256 text)
returns uuid
language plpgsql security definer set search_path = public as $$
begin
  return (api_oauth_connect_many(p_actor, array[p_workspace_id], p_client_id, p_client_name, p_scope))[1];
end $$;

-- A call with an OAuth token. Null when the person has no live connection for the app in a business where they
-- are still an owner or admin. Otherwise the call is counted once, against the first of those businesses by name
-- (so the limits are per connection, as with one business), and the answer lists every such business under
-- 'keys', which is what the server uses to read and save in each one.
create or replace function api_oauth_use(p_user_id uuid, p_client_id text, p_write boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k api_keys;
  v_first api_keys;
  v_keys jsonb := '[]'::jsonb;
  v_out jsonb;
begin
  if p_user_id is null or coalesce(p_client_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' then return null; end if;
  for k in select a.* from api_keys a join workspaces w on w.id = a.workspace_id
      where a.created_by = p_user_id and a.oauth_client_id = p_client_id and a.revoked_at is null
        and actor_role(a.created_by, a.workspace_id) in ('owner', 'admin')
      order by w.name, a.id loop
    if v_first.id is null then v_first := k; end if;
    v_keys := v_keys || jsonb_build_object('keyId', k.id, 'workspaceId', k.workspace_id);
  end loop;
  if v_first.id is null then return null; end if;
  v_out := api_key_count(v_first, p_write);
  if v_out is null or v_out ? 'error' then return v_out; end if;
  return v_out || jsonb_build_object('keys', v_keys);
end $$;

revoke all on function api_oauth_connect_many(uuid, uuid[], text, text, text) from public, anon, authenticated;
grant execute on function api_oauth_connect_many(uuid, uuid[], text, text, text) to service_role;
