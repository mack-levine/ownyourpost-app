-- Sign-in for agents on the MCP server (/mcp) with OAuth, through Supabase Auth's OAuth 2.1 server.
--
-- When a person approves an app (Claude, ChatGPT and the like) on /oauth/consent, they pick one business and
-- what the app may do there. That choice is stored as an API key row with oauth_client_id set, so everything
-- that protects a business with a pasted key protects it here too: the scope, the 120 and 30 a minute limits,
-- The owner-or-admin check on every call, the 20-key cap, the audit log, and Revoke on the settings page.
-- No one ever holds the key itself: key_sha256 is the hash of random bytes the server throws away, so the
-- row can only be used through api_oauth_use, with a token Supabase Auth signed for that person and app.

alter table api_keys add column oauth_client_id text
  check (oauth_client_id is null or oauth_client_id ~ '^[A-Za-z0-9_-]{1,100}$');

-- One live connection per person per app. Approving the app again replaces it.
create unique index api_keys_one_live_oauth on api_keys (created_by, oauth_client_id)
  where revoked_at is null and oauth_client_id is not null;

-- Counts one call against a key that was already found: its maker must still be an owner or admin. Same
-- answers as api_key_use: null, {keyId, workspaceId, scope}, or {error: 'rate_limited' | 'read_only'}.
create function api_key_count(k api_keys, p_write boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role;
  v_minute timestamptz := date_trunc('minute', engine_now());
  u api_key_usage;
begin
  v_role := actor_role(k.created_by, k.workspace_id);
  if v_role is null or v_role not in ('owner', 'admin') then return null; end if;

  insert into api_key_usage (key_id, minute, requests, writes) values (k.id, v_minute, 1, case when p_write then 1 else 0 end)
    on conflict (key_id, minute) do update
      set requests = api_key_usage.requests + 1, writes = api_key_usage.writes + excluded.writes
    returning * into u;
  if u.requests = 1 then delete from api_key_usage where key_id = k.id and minute < v_minute - interval '1 hour'; end if;
  if u.requests > 120 or (coalesce(p_write, false) and u.writes > 30) then
    return jsonb_build_object('error', 'rate_limited',
      'retryAfter', greatest(1, ceil(extract(epoch from (v_minute + interval '1 minute' - engine_now()))))::int);
  end if;
  if coalesce(p_write, false) and k.scope <> 'read_write' then return jsonb_build_object('error', 'read_only'); end if;
  update api_keys set last_used_at = engine_now()
    where id = k.id and (last_used_at is null or last_used_at < engine_now() - interval '1 minute');
  return jsonb_build_object('keyId', k.id, 'workspaceId', k.workspace_id, 'scope', k.scope);
end $$;

-- A person approves an app for one business. Same rules as making a key (api_key_create, 0044): an owner or
-- admin, only the owner where the business asks its owner to approve posts, at most 20 live keys. The person's
-- earlier connection to the same app, for any business, is revoked in the same step.
create function api_oauth_connect(p_actor uuid, p_workspace_id uuid, p_client_id text, p_client_name text, p_scope text, p_key_sha256 text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role;
  v_id uuid;
  v_old api_keys;
  v_label text := left('App: ' || coalesce(nullif(trim(regexp_replace(coalesce(p_client_name, ''), '[[:cntrl:]]', '', 'g')), ''), 'Connected app'), 60);
begin
  if coalesce(p_client_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'bad_client'; end if;
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
  select role into v_role from memberships where user_id = p_actor and workspace_id = p_workspace_id for share;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  if coalesce(p_scope, '') not in ('read', 'read_write') then raise exception 'bad_scope'; end if;
  perform 1 from workspaces where id = p_workspace_id for update;

  for v_old in select * from api_keys where created_by = p_actor and oauth_client_id = p_client_id and revoked_at is null for update loop
    update api_keys set revoked_at = engine_now(), revoked_by = p_actor where id = v_old.id;
    insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
      select w.org_id, v_old.workspace_id, 'user', p_actor, 'api_key.revoke', 'api_key', v_old.id from workspaces w where w.id = v_old.workspace_id;
  end loop;

  if (select count(*) from api_keys where workspace_id = p_workspace_id and revoked_at is null) >= 20 then raise exception 'too_many_keys'; end if;
  insert into api_keys (workspace_id, label, key_sha256, prefix, scope, created_by, oauth_client_id)
    values (p_workspace_id, v_label, lower(p_key_sha256), 'sst_app_', p_scope, p_actor, p_client_id) returning id into v_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'api_key.create', 'api_key', v_id,
      jsonb_build_object('label', v_label, 'scope', p_scope, 'oauthClientId', p_client_id)
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;

-- A call with an OAuth token: the person and app come from a token the server already checked with Supabase
-- Auth. Null when that person has no live connection for that app.
create function api_oauth_use(p_user_id uuid, p_client_id text, p_write boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k api_keys;
begin
  if p_user_id is null or coalesce(p_client_id, '') !~ '^[A-Za-z0-9_-]{1,100}$' then return null; end if;
  select * into k from api_keys where created_by = p_user_id and oauth_client_id = p_client_id and revoked_at is null;
  if not found then return null; end if;
  return api_key_count(k, p_write);
end $$;

-- Supabase Auth's custom access token hook (switched on in the dashboard, Authentication > Hooks, together with
-- the OAuth 2.1 server). A token issued to an OAuth app would otherwise be a full 'authenticated' token, good for
-- the Data API, Storage and every function a signed-in person may call, across all of the person's businesses.
-- The hook gives such a token the 'anon' role, which can read and change nothing here (no policy names anon or
-- public, and the functions open to anon are pure helpers), and the audience of the MCP server, which is the
-- only place that accepts it (lib/oauth-token.ts). Supabase Auth would still accept it as a web sign-in, so the
-- proxy and requireUser refuse a session holding one (lib/app-token.ts). A person's own sign-in has no client_id
-- and is left alone.
create function oauth_app_token_hook(event jsonb) returns jsonb
language plpgsql immutable as $$
declare
  c jsonb := event -> 'claims';
begin
  if coalesce(c ->> 'client_id', '') = '' then return event; end if;
  c := jsonb_set(c, '{role}', '"anon"');
  c := jsonb_set(c, '{aud}', '"https://ownyourpost.io/mcp"');
  -- The app sees who the person is only through the scopes shown on the consent page, never inside this token.
  c := c || jsonb_build_object('email', '', 'phone', '', 'user_metadata', '{}'::jsonb, 'app_metadata', '{}'::jsonb);
  return jsonb_set(event, '{claims}', c);
end $$;

revoke all on function oauth_app_token_hook(jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function oauth_app_token_hook(jsonb) to supabase_auth_admin';
  end if;
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'api_key_count(api_keys,boolean)', 'api_oauth_connect(uuid,uuid,text,text,text,text)', 'api_oauth_use(uuid,text,boolean)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
