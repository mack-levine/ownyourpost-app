-- Threads posts by itself, like Bluesky (0013), for accounts whose owner signs in on Threads' own screen
-- (2026-11-10). That sign-in needs SentStamp's Threads app ID and secret from Meta's developer dashboard,
-- so this adds a place to keep them and widens connect_account. Facebook Pages wait: posts made by an
-- app in Meta's Development mode are hidden from the public, and Live mode needs a privacy policy and
-- terms (docs/platforms/facebook-pages.md, 2026-11-10).

-- ---------- SentStamp's own app credentials, one row per platform sign-in ----------
-- The secret is encrypted by the app before it gets here, with the same key as account tokens.
-- Service role only: row-level security with no policy, like account_secrets. Which platforms may have a
-- row is decided in set_platform_app, the only way rows get written.
create table platform_apps (
  provider text primary key check (provider ~ '^[a-z_]{3,30}$'),
  app_id text not null check (app_id ~ '^[0-9]{5,25}$'),
  secret_ciphertext text not null check (secret_ciphertext <> ''),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table platform_apps enable row level security;
alter table platform_apps force row level security;

-- Operators run this copy of SentStamp. Only they may set the app credentials, which every business
-- on the site would sign in through. The list is engine_config 'operators': user ids, comma-separated.
create function is_operator(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and exists (
    select 1 from engine_config where key = 'operators' and p_user::text = any(string_to_array(replace(value, ' ', ''), ','))
  )
$$;

create function set_platform_app(p_actor uuid, p_provider text, p_app_id text, p_ciphertext text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_operator(p_actor) then raise exception 'not_allowed'; end if;
  if p_provider is null or p_provider not in ('threads') then raise exception 'unknown_provider'; end if;
  if coalesce(p_app_id, '') !~ '^[0-9]{5,25}$' then raise exception 'bad_app_id'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_secret'; end if;
  insert into platform_apps (provider, app_id, secret_ciphertext, updated_by, updated_at)
    values (p_provider, p_app_id, p_ciphertext, p_actor, engine_now())
    on conflict (provider) do update set app_id = excluded.app_id, secret_ciphertext = excluded.secret_ciphertext,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
end $$;

create function engine_platform_app(p_provider text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('app_id', app_id, 'secret_ciphertext', secret_ciphertext) from platform_apps where provider = p_provider
$$;

-- ---------- connect_account: Bluesky and Threads ----------
-- As in 0013, plus when the account's token runs out, which the app learns at sign-in.
-- Still words only: an account with photo posts waiting stays hand-posted.
drop function connect_account(uuid, uuid, uuid, text);

create function connect_account(
  p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_ciphertext text, p_token_expires_at timestamptz default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  select * into a from social_accounts where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  if a.platform not in ('bluesky', 'threads') then raise exception 'platform_not_supported'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_tokens'; end if;
  if exists (
    select 1 from post_targets pt join post_media pm on pm.post_id = pt.post_id
    where pt.account_id = p_account_id
      and pt.status in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner')
  ) then raise exception 'has_photo_posts'; end if;

  insert into account_secrets (account_id, ciphertext) values (p_account_id, p_ciphertext)
    on conflict (account_id) do update set ciphertext = excluded.ciphertext, version = account_secrets.version + 1, updated_at = engine_now();
  update social_accounts set publish_mode = 'auto', token_ref = 'account_secrets:' || p_account_id, token_expires_at = p_token_expires_at
    where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.connect', 'social_account', p_account_id,
      jsonb_build_object('publish_mode', a.publish_mode, 'status', a.status), jsonb_build_object('publish_mode', 'auto')
    from workspaces w where w.id = p_workspace_id;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'is_operator(uuid)', 'set_platform_app(uuid,text,text,text)', 'engine_platform_app(text)',
    'connect_account(uuid,uuid,uuid,text,timestamptz)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
