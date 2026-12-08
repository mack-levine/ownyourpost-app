-- Composer, hand-posted accounts and the wake-on-work sweeper (2026-10-31).
-- Like 0002, the web app calls these with the service role and passes the signed-in user as p_actor;
-- each function checks that user's role itself.

-- ---------- Accounts the owner posts to by hand ----------
create function add_assisted_account(p_actor uuid, p_workspace_id uuid, p_platform platform, p_handle text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_handle text := lower(regexp_replace(trim(coalesce(p_handle, '')), '^@', ''));
  v_id uuid;
begin
  if coalesce(actor_role(p_actor, p_workspace_id)::text, '') not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_handle !~ '^[a-z0-9_.-]{1,100}$' then raise exception 'bad_handle'; end if;
  if exists (select 1 from workspace_holds where workspace_id = p_workspace_id and p_platform = any(blocked_platforms)) then
    raise exception 'platform_blocked';
  end if;
  insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode)
    values (p_workspace_id, p_platform, v_handle, v_handle, 'business', null, 'assisted')
    returning id into v_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'account.add_assisted', 'social_account', v_id,
      jsonb_build_object('platform', p_platform, 'handle', v_handle)
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;

-- ---------- Create a post with one target per account ----------
-- p_targets: [{"accountId": uuid, "postType": text, "caption": text|null}]; a null caption uses the base caption.
-- Owners and admins schedule directly; editors' posts wait for approval. A null time saves a draft.
create function create_post(
  p_actor uuid, p_workspace_id uuid, p_caption text, p_scheduled_at timestamptz, p_tz text, p_targets jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_status target_status;
  v_post uuid;
  v_target uuid;
  v_blocked platform[];
  t jsonb;
  a social_accounts;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if p_scheduled_at is not null and p_scheduled_at < engine_now() - interval '1 minute' then raise exception 'time_in_past'; end if;
  if p_tz is null or not exists (select 1 from pg_timezone_names where name = p_tz) then raise exception 'bad_timezone'; end if;
  v_status := case when p_scheduled_at is null then 'draft'
                   when v_role in ('owner', 'admin') then 'scheduled' else 'pending_approval' end;
  select blocked_platforms into v_blocked from workspace_holds where workspace_id = p_workspace_id;

  insert into posts (workspace_id, author_kind, author_id, base_caption, scheduled_at, scheduled_tz)
    values (p_workspace_id, 'user', p_actor, coalesce(p_caption, ''), p_scheduled_at, p_tz)
    returning id into v_post;

  for t in select * from jsonb_array_elements(p_targets) loop
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = p_workspace_id;
    if a.id is null then raise exception 'unknown_account'; end if;
    if a.platform = any(coalesce(v_blocked, '{}')) then raise exception 'platform_blocked'; end if;
    insert into post_targets (post_id, account_id, status, post_type, overrides, due_at)
      values (v_post, a.id, v_status, coalesce(t ->> 'postType', 'text'),
        case when t ->> 'caption' is null then '{}'::jsonb else jsonb_build_object('caption', t ->> 'caption') end,
        p_scheduled_at)
      returning id into v_target;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (v_target, null, v_status, 'created in the composer', 'user', p_actor, engine_now());
  end loop;

  perform engine_refresh_post_status(v_post);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.create', 'post', v_post,
      jsonb_build_object('status', v_status, 'targets', jsonb_array_length(p_targets))
    from workspaces w where w.id = p_workspace_id;
  return v_post;
end $$;

-- ---------- Wake on work ----------
-- Supabase's scheduler runs engine_wake() every minute. It starts the sweeper (a Trigger.dev task) only when
-- something needs it, so a quiet minute costs nothing. Each condition matches what one part of
-- PublishEngine.sweep() acts on, and stops matching once the sweep has handled it. An hourly scheduled
-- sweep runs as well, as a safety net.
create function engine_sweep_needed() returns boolean
language sql stable set search_path = public as $$
  select exists (
    -- pre-flight 30 minutes out, or a job missing, mistimed or overdue for a post due within 2 minutes
    select 1 from post_targets pt join posts p on p.id = pt.post_id
    where pt.status = 'scheduled' and coalesce(pt.due_at, p.scheduled_at) <= engine_now() + interval '30 minutes'
      and (pt.preflight_at is null
        or (coalesce(pt.due_at, p.scheduled_at) <= engine_now() + interval '2 minutes'
          and (pt.job_due_at is distinct from coalesce(pt.due_at, p.scheduled_at)
            or coalesce(pt.due_at, p.scheduled_at) < engine_now() - interval '20 seconds')))
  ) or exists (
    select 1 from post_targets where status = 'publishing' and lease_until < engine_now()
  ) or exists (
    select 1 from post_targets where status in ('outcome_unknown', 'platform_processing') and next_check_at <= engine_now()
  ) or exists (
    select 1 from post_targets where status in ('failed', 'at_risk', 'awaiting_owner') and alerted_at is null
  ) or exists (
    -- posts held for an account that is healthy again
    select 1 from post_targets pt join social_accounts s on s.id = pt.account_id
    where pt.status = 'at_risk' and pt.last_error_affects_account and s.status = 'active'
  ) or exists (
    select 1 from alerts where resolved_at is null and notified_at is null and (severity = 'red' or code = 'assisted.your_turn')
  )
$$;

-- Starts the sweeper through Trigger.dev's API. Does nothing until the key is in Supabase Vault
-- (name: trigger_secret_key), so nothing runs before Trigger.dev is set up.
create function engine_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text;
begin
  if not engine_sweep_needed() then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'trigger_secret_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url := 'https://api.trigger.dev/api/v1/tasks/publish-sweeper/trigger',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    -- one sweep per minute at most, however many wakes overlap
    body := jsonb_build_object('payload', '{}'::jsonb,
      'options', jsonb_build_object('idempotencyKey', 'sweep-' || to_char(engine_now(), 'YYYYMMDDHH24MI')))
  );
end $$;

revoke all on function add_assisted_account(uuid, uuid, platform, text) from public, anon, authenticated;
revoke all on function create_post(uuid, uuid, text, timestamptz, text, jsonb) from public, anon, authenticated;
revoke all on function engine_sweep_needed() from public, anon, authenticated;
revoke all on function engine_wake() from public, anon, authenticated;

-- The every-minute schedule needs pg_cron and pg_net, which Supabase has and the test database doesn't.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    perform cron.schedule('sentstamp-wake', '* * * * *', 'select public.engine_wake()');
  end if;
end $$;
