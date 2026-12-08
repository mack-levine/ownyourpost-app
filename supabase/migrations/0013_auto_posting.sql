-- Automatic posting from the app itself, with no job service (2026-11-09).
-- Supabase's every-minute engine_wake() now asks the app to run the publishing engine (/api/publish) whenever
-- there is work. Bluesky is the first platform that posts this way; the owner connects it with a Bluesky app
-- password, which is used once to sign in and never stored.

-- ---------- Login tokens ----------
-- The session tokens of accounts SentStamp posts to itself. The app encrypts them before they get here
-- (AES-256-GCM, key held only in the app's environment), so a copy of the database alone can't post.
-- Service role only: row-level security with no policy, like engine_config, so members and visitors read nothing.
create table account_secrets (
  account_id uuid primary key references social_accounts(id) on delete cascade,
  ciphertext text not null,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table account_secrets enable row level security;
alter table account_secrets force row level security;

create function engine_account_secret(p_account_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ciphertext', ciphertext, 'version', version) from account_secrets where account_id = p_account_id
$$;

-- Saves refreshed tokens only if nobody else saved since we read them. Bluesky's refresh tokens are
-- single-use, so the loser of a race must not overwrite the winner's.
create function engine_save_account_secret(p_account_id uuid, p_ciphertext text, p_expect_version integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update account_secrets set ciphertext = p_ciphertext, version = version + 1, updated_at = engine_now()
    where account_id = p_account_id and version = p_expect_version;
  return found;
end $$;

-- ---------- Connect, and go back to posting by hand ----------
-- The app has already signed in to the platform and encrypted the tokens; this stores them and switches
-- the account to automatic. Photos are not posted automatically yet, so an account with photo posts
-- waiting stays hand-posted rather than have those posts go out without their photos.
create function connect_account(p_actor uuid, p_workspace_id uuid, p_account_id uuid, p_ciphertext text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  select * into a from social_accounts where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  if a.platform <> 'bluesky' then raise exception 'platform_not_supported'; end if;
  if coalesce(p_ciphertext, '') = '' then raise exception 'no_tokens'; end if;
  if exists (
    select 1 from post_targets pt join post_media pm on pm.post_id = pt.post_id
    where pt.account_id = p_account_id
      and pt.status in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner')
  ) then raise exception 'has_photo_posts'; end if;

  insert into account_secrets (account_id, ciphertext) values (p_account_id, p_ciphertext)
    on conflict (account_id) do update set ciphertext = excluded.ciphertext, version = account_secrets.version + 1, updated_at = engine_now();
  update social_accounts set publish_mode = 'auto', token_ref = 'account_secrets:' || p_account_id, token_expires_at = null
    where id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.connect', 'social_account', p_account_id,
      jsonb_build_object('publish_mode', a.publish_mode, 'status', a.status), jsonb_build_object('publish_mode', 'auto')
    from workspaces w where w.id = p_workspace_id;
end $$;

-- True while a posting run holds the lock (see "The runner" below).
create function engine_runner_live() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from engine_config where key = 'runner_lock' and split_part(value, '|', 2)::bigint >= engine_now_ms())
$$;

-- Taken by everything that must not overlap a posting run: starting one, and taking an account's
-- sign-in away. Held to the end of the transaction.
create function engine_runner_gate() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('sentstamp.runner'));
end $$;

-- Back to "you post, we remind you". The stored tokens are deleted. Posts already scheduled stay
-- scheduled and turn into reminders at their time. Refused while a posting run is under way: that run
-- has already read the account as automatic and could post after we said it wouldn't.
create function account_post_by_hand(p_actor uuid, p_workspace_id uuid, p_account_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  select * into a from social_accounts where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  perform engine_runner_gate();
  if a.publish_mode = 'auto' and engine_runner_live() then raise exception 'runner_busy'; end if;
  if exists (select 1 from post_targets where account_id = p_account_id and status in ('publishing', 'outcome_unknown', 'platform_processing')) then
    raise exception 'has_open_posts';
  end if;
  update social_accounts set publish_mode = 'assisted', token_ref = null, token_expires_at = null, status = 'active' where id = p_account_id;
  delete from account_secrets where account_id = p_account_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.post_by_hand', 'social_account', p_account_id,
      jsonb_build_object('publish_mode', a.publish_mode, 'status', a.status), jsonb_build_object('publish_mode', 'assisted')
    from workspaces w where w.id = p_workspace_id;
end $$;

-- Removing an account also forgets its tokens (the row itself is kept for the record of past posts).
-- Like going back to hand-posting, an automatic account can't be removed in the middle of a posting run.
create function account_secrets_forget() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.removed_at is not null and old.removed_at is null then
    if old.publish_mode = 'auto' then
      perform engine_runner_gate();
      if engine_runner_live() then raise exception 'runner_busy'; end if;
    end if;
    delete from account_secrets where account_id = new.id;
  end if;
  return new;
end $$;
create trigger social_accounts_forget_secret after update of removed_at on social_accounts
  for each row execute function account_secrets_forget();

-- Removing an account: cancel its waiting posts and remove it, all or nothing. Before this the app
-- cancelled the posts first, so a removal that was then refused had still emptied the account's queue.
-- Returns how many posts were cancelled.
create function remove_account_cancelling(p_actor uuid, p_workspace_id uuid, p_account_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_mode text;
  r record;
  n integer := 0;
begin
  if coalesce(actor_role(p_actor, p_workspace_id)::text, '') not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  select publish_mode into v_mode from social_accounts
    where id = p_account_id and workspace_id = p_workspace_id and removed_at is null for update;
  if not found then raise exception 'unknown_account'; end if;
  perform engine_runner_gate();
  if v_mode = 'auto' and engine_runner_live() then raise exception 'runner_busy'; end if;
  for r in
    select id, attempt_generation as gen, status from post_targets
    where account_id = p_account_id and status in ('draft', 'pending_approval', 'approved', 'scheduled', 'awaiting_owner', 'at_risk')
  loop
    if engine_update_target(r.id, jsonb_build_object('status', r.status, 'generation', r.gen), 'cancelled',
         jsonb_build_object('leaseUntil', null, 'claimToken', null), 'cancelled', 'user', p_actor) is not null then
      perform engine_resolve_alerts(jsonb_build_object('targetId', r.id));
      n := n + 1;
    end if;
  end loop;
  -- Refuses (and so undoes the cancellations above) if a post is still going out.
  perform remove_account(p_actor, p_workspace_id, p_account_id);
  return n;
end $$;

-- ---------- The runner ----------
-- One run at a time: two at once could both spend the same single-use refresh token. A run that dies
-- frees the lock when its time is up, so the caller's time must be longer than the run can possibly last.
create function engine_runner_lock(p_holder text, p_ttl_seconds integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform engine_runner_gate();
  insert into engine_config (key, value) values ('runner_lock', p_holder || '|' || (engine_now_ms() + p_ttl_seconds * 1000))
    on conflict (key) do update set value = excluded.value
    where split_part(engine_config.value, '|', 2)::bigint < engine_now_ms() or split_part(engine_config.value, '|', 1) = p_holder;
  return found;
end $$;

create function engine_runner_unlock(p_holder text) returns void
language sql security definer set search_path = public as $$
  delete from engine_config where key = 'runner_lock' and split_part(value, '|', 1) = p_holder
$$;

-- Only the database's own scheduler may start a run: it sends this secret, which never leaves the database
-- except in that call.
insert into engine_config (key, value)
  values ('runner_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (key) do nothing;

create function engine_runner_secret_ok(p_secret text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from engine_config where key = 'runner_secret' and value = p_secret and length(p_secret) >= 32)
$$;

-- Same as 0012, except that the publishing engine is started in the app (app_url is set) instead of
-- through Trigger.dev. The Trigger.dev path stays for a database with no app address.
create or replace function engine_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text;
  v_app text;
  v_secret text;
begin
  perform engine_hand_due_to_owner();

  select value into v_app from engine_config where key = 'app_url';
  if v_app is not null and exists (
    select 1 from alerts a where a.resolved_at is null
      and ((a.notified_at is null and (a.severity = 'red' or a.code = 'assisted.your_turn')) or engine_reminder_due(a))
  ) then
    perform net.http_post(url := v_app || '/api/notify', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json'));
  end if;

  if not engine_sweep_needed() then return; end if;
  if v_app is not null then
    select value into v_secret from engine_config where key = 'runner_secret';
    perform net.http_post(url := v_app || '/api/publish', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-sentstamp-runner', v_secret));
    return;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'trigger_secret_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url := 'https://api.trigger.dev/api/v1/tasks/publish-sweeper/trigger',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object('payload', '{}'::jsonb,
      'options', jsonb_build_object('idempotencyKey', 'sweep-' || to_char(engine_now(), 'YYYYMMDDHH24MI')))
  );
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'engine_account_secret(uuid)', 'engine_save_account_secret(uuid,text,integer)', 'connect_account(uuid,uuid,uuid,text)',
    'account_post_by_hand(uuid,uuid,uuid)', 'account_secrets_forget()', 'engine_runner_lock(text,integer)',
    'engine_runner_unlock(text)', 'engine_runner_secret_ok(text)', 'engine_runner_live()', 'engine_runner_gate()',
    'remove_account_cancelling(uuid,uuid,uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
