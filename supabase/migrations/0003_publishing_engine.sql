-- Publishing engine (M3). Spec: docs/spec/connectors.md. Code: packages/engine.
-- The engine reads and writes targets only through the engine_* functions below (service role only).
-- Each function is one transaction, so every status change is a compare-and-set on the current row.
-- Times cross the boundary as epoch milliseconds; engine_now() is the only clock that decides anything.

-- ---------- Target columns the engine needs ----------
alter table post_targets rename column next_attempt_at to due_at;   -- when to act next; null = the post's slot
alter table post_targets
  add column post_type text not null default 'text',
  add column media jsonb not null default '[]',             -- rendition refs for this target's platform
  add column scheduled_by actor_kind not null default 'user',
  add column time_sensitive boolean not null default false,
  add column priority smallint not null default 1,
  add column failures integer not null default 0,
  add column rerenders integer not null default 0,
  add column first_attempt_at timestamptz,
  add column attempt_started_at timestamptz,
  add column retry_deadline timestamptz,
  add column lease_until timestamptz,
  add column claim_token text,
  add column next_check_at timestamptz,
  add column check_deadline timestamptz,
  add column poll_count integer not null default 0,
  add column last_error_affects_account boolean not null default false,
  add column alerted_at timestamptz,
  add column preflight_at timestamptz,
  add column quota_moves integer not null default 0,
  add column job_seq integer not null default 0,
  add column job_due_at timestamptz,
  add column job_run_id text;

create index post_targets_status_due on post_targets (status, due_at);
create index post_targets_lease on post_targets (lease_until) where status = 'publishing';
create index post_targets_check on post_targets (next_check_at) where status in ('outcome_unknown', 'platform_processing');
create index post_targets_account_status on post_targets (account_id, status);

-- ---------- Allowed transitions: a copy of TRANSITIONS in packages/engine/src/states.ts ----------
create function engine_transitions() returns table (from_status target_status, to_status target_status)
language sql immutable as $$ values
  ('draft'::target_status,'pending_approval'::target_status), ('draft','scheduled'), ('draft','cancelled'),
  ('pending_approval','approved'), ('pending_approval','draft'), ('pending_approval','cancelled'),
  ('approved','scheduled'), ('approved','draft'), ('approved','cancelled'),
  ('scheduled','at_risk'), ('scheduled','publishing'), ('scheduled','draft'), ('scheduled','cancelled'),
  ('at_risk','scheduled'), ('at_risk','draft'), ('at_risk','cancelled'),
  ('publishing','published'), ('publishing','platform_processing'), ('publishing','outcome_unknown'), ('publishing','scheduled'), ('publishing','failed'),
  ('platform_processing','published'), ('platform_processing','failed'), ('platform_processing','outcome_unknown'), ('platform_processing','scheduled'),
  ('outcome_unknown','published'), ('outcome_unknown','platform_processing'), ('outcome_unknown','scheduled'),
  ('failed','scheduled'), ('failed','cancelled')
$$;

-- ---------- Alerts: the red banner, push and email ----------
create table alerts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  account_id uuid references social_accounts(id),
  target_id uuid references post_targets(id),
  dedupe_key text not null,
  severity text not null check (severity in ('red', 'amber', 'info')),
  code text not null,
  message text not null,
  action text not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  resolved_at timestamptz,
  notified_at timestamptz
);
create unique index alerts_one_open_per_key on alerts (dedupe_key) where resolved_at is null;
create index alerts_open_by_workspace on alerts (workspace_id) where resolved_at is null;

-- Token buckets per platform app and per account.
create table rate_buckets (
  key text primary key,
  tokens double precision not null,
  updated_at timestamptz not null
);

do $$
declare t text;
begin
  foreach t in array array['alerts', 'rate_buckets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
  end loop;
end $$;
revoke truncate, references, trigger on alerts, rate_buckets from anon, authenticated;
create policy member_read on alerts for select to authenticated using (is_member(workspace_id));
-- rate_buckets: no client policy (service role only).

-- ---------- Clock and conversions ----------
create function engine_now() returns timestamptz language sql stable as $$ select now() $$;
create function engine_ms(t timestamptz) returns bigint language sql immutable as $$ select (extract(epoch from t) * 1000)::bigint $$;
create function engine_ts(ms bigint) returns timestamptz language sql immutable as $$ select to_timestamp(ms / 1000.0) $$;
create function engine_now_ms() returns bigint language sql stable as $$ select engine_ms(engine_now()) $$;

-- ---------- Derived post status: a copy of derivePostStatus in states.ts ----------
create function engine_derive_post_status(s target_status[]) returns post_status
language plpgsql immutable as $$
declare
  live target_status[] := array(select x from unnest(s) x where x <> 'cancelled');
begin
  if cardinality(s) = 0 then return 'draft'; end if;
  if cardinality(live) = 0 then return 'cancelled'; end if;
  if live && array['publishing', 'outcome_unknown', 'platform_processing']::target_status[] then return 'publishing'; end if;
  if 'published' = any(live) then
    if live && array['scheduled', 'at_risk']::target_status[] then return 'publishing'; end if;
    if 'failed' = any(live) then return 'partially_published'; end if;
    if 'published' = all(live) then return 'published'; end if;
    return 'partially_published';
  end if;
  if 'failed' = any(live) then return 'failed'; end if;
  if live && array['scheduled', 'at_risk']::target_status[] then return 'scheduled'; end if;
  if 'approved' = any(live) then return 'approved'; end if;
  if 'pending_approval' = any(live) then return 'pending_approval'; end if;
  return 'draft';
end $$;

create function engine_refresh_post_status(p_post_id uuid) returns void
language sql as $$
  update posts p set status = engine_derive_post_status(array(select status from post_targets where post_id = p_post_id)),
                     updated_at = engine_now()
  where p.id = p_post_id;
$$;

-- ---------- Reads ----------
create view engine_targets with (security_invoker = true) as
select
  pt.id, pt.post_id, p.workspace_id, pt.account_id, pt.status,
  coalesce(pt.overrides ->> 'caption', p.base_caption) as caption,
  pt.post_type, pt.overrides, pt.disclosure, pt.media,
  engine_ms(p.scheduled_at) as scheduled_at,
  engine_ms(coalesce(pt.due_at, p.scheduled_at)) as due_at,
  pt.scheduled_by, pt.time_sensitive, pt.priority,
  pt.attempt_generation as generation, pt.attempt_count, pt.failures, pt.rerenders,
  engine_ms(pt.first_attempt_at) as first_attempt_at, engine_ms(pt.attempt_started_at) as attempt_started_at,
  engine_ms(pt.retry_deadline) as retry_deadline, engine_ms(pt.lease_until) as lease_until, pt.claim_token,
  engine_ms(pt.next_check_at) as next_check_at, engine_ms(pt.check_deadline) as check_deadline, pt.poll_count,
  pt.platform_post_id, pt.permalink, pt.confirmation, engine_ms(pt.published_at) as published_at,
  case when pt.last_error_code is null then null else jsonb_build_object(
    'class', pt.last_error_class, 'code', pt.last_error_code, 'message', pt.last_error_message,
    'action', pt.last_error_action, 'affectsAccount', pt.last_error_affects_account) end as last_error,
  engine_ms(pt.alerted_at) as alerted_at, engine_ms(pt.preflight_at) as preflight_at, pt.quota_moves,
  pt.job_seq, engine_ms(pt.job_due_at) as job_due_at, pt.job_run_id
from post_targets pt join posts p on p.id = pt.post_id;
revoke all on engine_targets from anon, authenticated;

create function engine_get_target(p_id uuid) returns jsonb
language sql stable as $$ select to_jsonb(v) from engine_targets v where v.id = p_id $$;

create function engine_list_targets(p_filter jsonb) returns setof jsonb
language sql stable as $$
  select to_jsonb(v) from engine_targets v
  where (not p_filter ? 'statuses' or v.status::text in (select jsonb_array_elements_text(p_filter -> 'statuses')))
    and (not p_filter ? 'accountId' or v.account_id = (p_filter ->> 'accountId')::uuid)
    and (not p_filter ? 'dueBefore' or v.due_at <= (p_filter ->> 'dueBefore')::bigint)
    and (not p_filter ? 'leaseExpiredBefore' or v.lease_until < (p_filter ->> 'leaseExpiredBefore')::bigint)
    and (not p_filter ? 'checkDueBefore' or v.next_check_at <= (p_filter ->> 'checkDueBefore')::bigint)
    and (not coalesce((p_filter ->> 'unalerted')::boolean, false) or v.alerted_at is null)
  order by v.due_at, v.id
  limit coalesce((p_filter ->> 'limit')::int, 10000)
$$;

create function engine_get_account(p_id uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', s.id, 'workspaceId', s.workspace_id, 'workspaceName', w.name, 'platform', s.platform,
    'handle', coalesce(s.handle, s.platform_account_id), 'status', s.status, 'tokenExpiresAt', engine_ms(s.token_expires_at))
  from social_accounts s join workspaces w on w.id = s.workspace_id where s.id = p_id
$$;

-- ---------- Writes ----------
create function engine_update_target(
  p_id uuid, p_expect jsonb, p_to target_status, p_patch jsonb, p_reason text, p_actor_kind actor_kind, p_actor_id uuid
) returns jsonb
language plpgsql as $$
declare
  cur post_targets;
  v_now timestamptz := engine_now();
  v_bad text[];
  e jsonb := p_patch -> 'lastError';
begin
  select array_agg(k) into v_bad from jsonb_object_keys(p_patch) k where k <> all (array[
    'media', 'dueAt', 'generation', 'attemptCount', 'failures', 'rerenders', 'firstAttemptAt', 'attemptStartedAt',
    'retryDeadline', 'leaseUntil', 'claimToken', 'nextCheckAt', 'checkDeadline', 'pollCount', 'platformPostId', 'permalink',
    'confirmation', 'publishedAt', 'lastError', 'alertedAt', 'preflightAt', 'quotaMoves', 'jobSeq', 'jobDueAt', 'jobRunId']);
  if v_bad is not null then raise exception 'engine_update_target: fields not writable by the engine: %', v_bad; end if;

  select * into cur from post_targets where id = p_id for update;
  if not found then return null; end if;
  if cur.status::text <> p_expect ->> 'status' then return null; end if;
  if p_expect ? 'claimToken' and cur.claim_token is distinct from (p_expect ->> 'claimToken') then return null; end if;
  if p_expect ? 'generation' and cur.attempt_generation <> (p_expect ->> 'generation')::int then return null; end if;

  if p_to is not null and p_to <> cur.status then
    if not exists (select 1 from engine_transitions() x where x.from_status = cur.status and x.to_status = p_to) then
      raise exception 'illegal_transition: % -> %', cur.status, p_to using errcode = 'check_violation';
    end if;
    insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, actor_id, at)
      values (p_id, cur.status, p_to, p_reason, p_actor_kind, p_actor_id, v_now);
    if p_actor_kind <> 'system' then
      insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after, at)
        select w.org_id, w.id, p_actor_kind, p_actor_id, 'target.' || p_to, 'post_target', p_id,
               jsonb_build_object('status', cur.status), jsonb_build_object('status', p_to, 'reason', p_reason), v_now
        from posts p join workspaces w on w.id = p.workspace_id where p.id = cur.post_id;
    end if;
  end if;

  update post_targets set
    status = coalesce(p_to, cur.status),
    media = case when p_patch ? 'media' then p_patch -> 'media' else media end,
    due_at = case when p_patch ? 'dueAt' then engine_ts((p_patch ->> 'dueAt')::bigint) else due_at end,
    attempt_generation = case when p_patch ? 'generation' then (p_patch ->> 'generation')::int else attempt_generation end,
    attempt_count = case when p_patch ? 'attemptCount' then (p_patch ->> 'attemptCount')::int else attempt_count end,
    failures = case when p_patch ? 'failures' then (p_patch ->> 'failures')::int else failures end,
    rerenders = case when p_patch ? 'rerenders' then (p_patch ->> 'rerenders')::int else rerenders end,
    first_attempt_at = case when p_patch ? 'firstAttemptAt' then engine_ts((p_patch ->> 'firstAttemptAt')::bigint) else first_attempt_at end,
    attempt_started_at = case when p_patch ? 'attemptStartedAt' then engine_ts((p_patch ->> 'attemptStartedAt')::bigint) else attempt_started_at end,
    retry_deadline = case when p_patch ? 'retryDeadline' then engine_ts((p_patch ->> 'retryDeadline')::bigint) else retry_deadline end,
    lease_until = case when p_patch ? 'leaseUntil' then engine_ts((p_patch ->> 'leaseUntil')::bigint) else lease_until end,
    claim_token = case when p_patch ? 'claimToken' then p_patch ->> 'claimToken' else claim_token end,
    next_check_at = case when p_patch ? 'nextCheckAt' then engine_ts((p_patch ->> 'nextCheckAt')::bigint) else next_check_at end,
    check_deadline = case when p_patch ? 'checkDeadline' then engine_ts((p_patch ->> 'checkDeadline')::bigint) else check_deadline end,
    poll_count = case when p_patch ? 'pollCount' then (p_patch ->> 'pollCount')::int else poll_count end,
    platform_post_id = case when p_patch ? 'platformPostId' then p_patch ->> 'platformPostId' else platform_post_id end,
    permalink = case when p_patch ? 'permalink' then p_patch ->> 'permalink' else permalink end,
    confirmation = case when p_patch ? 'confirmation' then p_patch ->> 'confirmation' else confirmation end,
    published_at = case when p_patch ? 'publishedAt' then engine_ts((p_patch ->> 'publishedAt')::bigint) else published_at end,
    confirmed_at = case when p_patch ->> 'confirmation' = 'read_back' then engine_ts((p_patch ->> 'publishedAt')::bigint) else confirmed_at end,
    last_error_class = case when p_patch ? 'lastError' then (e ->> 'class')::error_class else last_error_class end,
    last_error_code = case when p_patch ? 'lastError' then e ->> 'code' else last_error_code end,
    last_error_message = case when p_patch ? 'lastError' then e ->> 'message' else last_error_message end,
    last_error_action = case when p_patch ? 'lastError' then e ->> 'action' else last_error_action end,
    last_error_affects_account = case when p_patch ? 'lastError' then coalesce((e ->> 'affectsAccount')::boolean, false) else last_error_affects_account end,
    alerted_at = case when p_patch ? 'alertedAt' then engine_ts((p_patch ->> 'alertedAt')::bigint) else alerted_at end,
    preflight_at = case when p_patch ? 'preflightAt' then engine_ts((p_patch ->> 'preflightAt')::bigint) else preflight_at end,
    quota_moves = case when p_patch ? 'quotaMoves' then (p_patch ->> 'quotaMoves')::int else quota_moves end,
    job_seq = case when p_patch ? 'jobSeq' then (p_patch ->> 'jobSeq')::int else job_seq end,
    job_due_at = case when p_patch ? 'jobDueAt' then engine_ts((p_patch ->> 'jobDueAt')::bigint) else job_due_at end,
    job_run_id = case when p_patch ? 'jobRunId' then p_patch ->> 'jobRunId' else job_run_id end
  where id = p_id;

  if p_to is not null and p_to <> cur.status then perform engine_refresh_post_status(cur.post_id); end if;
  return engine_get_target(p_id);
end $$;

-- scheduled -> publishing, only for the current generation and only once it is due by the database clock.
create function engine_claim(p_id uuid, p_generation int, p_token text, p_lease_ms bigint) returns jsonb
language plpgsql as $$
declare
  v_now timestamptz := engine_now();
  v_post uuid;
begin
  update post_targets pt set
    status = 'publishing', claim_token = p_token, lease_until = v_now + p_lease_ms * interval '1 millisecond',
    attempt_count = pt.attempt_count + 1, attempt_started_at = v_now, first_attempt_at = coalesce(pt.first_attempt_at, v_now)
  from posts p
  where pt.id = p_id and p.id = pt.post_id and pt.status = 'scheduled' and pt.attempt_generation = p_generation
    and coalesce(pt.due_at, p.scheduled_at) <= v_now
  returning pt.post_id into v_post;
  if v_post is null then return null; end if;
  insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, at)
    values (p_id, 'scheduled', 'publishing', 'publish job started', 'system', v_now);
  perform engine_refresh_post_status(v_post);
  return engine_get_target(p_id);
end $$;

create function engine_record_attempt(p jsonb) returns void
language sql as $$
  insert into publish_attempts (target_id, generation, idempotency_key, response_body, error_code, error_class, duration_ms, started_at)
  values ((p ->> 'targetId')::uuid, (p ->> 'generation')::int, p ->> 'idempotencyKey',
          jsonb_build_object('ok', (p ->> 'ok')::boolean, 'platformPostId', p ->> 'platformPostId'),
          p ->> 'errorCode', (p ->> 'errorClass')::error_class, (p ->> 'durationMs')::int, engine_ts((p ->> 'startedAt')::bigint))
$$;

create function engine_set_account_status(p_id uuid, p_status account_status, p_actor_kind actor_kind, p_actor_id uuid) returns void
language plpgsql as $$
declare v_before account_status;
begin
  select status into v_before from social_accounts where id = p_id for update;
  if v_before is null or v_before = p_status then return; end if;
  update social_accounts set status = p_status where id = p_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after, at)
    select w.org_id, w.id, p_actor_kind, p_actor_id, 'account.status', 'social_account', p_id,
           jsonb_build_object('status', v_before), jsonb_build_object('status', p_status), engine_now()
    from social_accounts s join workspaces w on w.id = s.workspace_id where s.id = p_id;
end $$;

-- Take one token from every bucket in p_rules ([{key, capacity, refillPerMs}]) or none.
create function engine_take_tokens(p_rules jsonb) returns jsonb
language plpgsql as $$
declare
  v_now timestamptz := engine_now();
  r jsonb;
  b rate_buckets;
  v_tokens double precision;
  v_wait bigint := 0;
begin
  for r in select x from jsonb_array_elements(p_rules) x order by x ->> 'key' loop
    insert into rate_buckets (key, tokens, updated_at) values (r ->> 'key', (r ->> 'capacity')::double precision, v_now)
      on conflict (key) do nothing;
    select * into b from rate_buckets where key = r ->> 'key' for update;
    v_tokens := least((r ->> 'capacity')::double precision,
      b.tokens + greatest(0, engine_ms(v_now) - engine_ms(b.updated_at)) * (r ->> 'refillPerMs')::double precision);
    if v_tokens < 1 then
      v_wait := greatest(v_wait, ceil((1 - v_tokens) / (r ->> 'refillPerMs')::double precision)::bigint);
    end if;
  end loop;
  if v_wait > 0 then return jsonb_build_object('ok', false, 'waitMs', v_wait); end if;
  for r in select x from jsonb_array_elements(p_rules) x loop
    update rate_buckets set
      tokens = least((r ->> 'capacity')::double precision,
        tokens + greatest(0, engine_ms(v_now) - engine_ms(updated_at)) * (r ->> 'refillPerMs')::double precision) - 1,
      updated_at = greatest(updated_at, v_now)
    where key = r ->> 'key';
  end loop;
  return jsonb_build_object('ok', true);
end $$;

create function engine_alert_json(a alerts) returns jsonb language sql stable as $$
  select jsonb_build_object('id', a.id, 'workspaceId', a.workspace_id, 'accountId', a.account_id, 'targetId', a.target_id,
    'dedupeKey', a.dedupe_key, 'severity', a.severity, 'code', a.code, 'message', a.message, 'action', a.action,
    'createdAt', engine_ms(a.created_at), 'updatedAt', engine_ms(a.updated_at),
    'resolvedAt', engine_ms(a.resolved_at), 'notifiedAt', engine_ms(a.notified_at))
$$;

create function engine_open_alert(p jsonb) returns jsonb
language plpgsql as $$
declare
  v_now timestamptz := engine_now();
  a alerts;
  v_id uuid;
  v_created boolean;
begin
  insert into alerts (workspace_id, account_id, target_id, dedupe_key, severity, code, message, action, created_at, updated_at)
  values ((p ->> 'workspaceId')::uuid, (p ->> 'accountId')::uuid, (p ->> 'targetId')::uuid, p ->> 'dedupeKey',
          p ->> 'severity', p ->> 'code', p ->> 'message', p ->> 'action', v_now, v_now)
  on conflict (dedupe_key) where resolved_at is null do update set
    severity = excluded.severity, code = excluded.code, message = excluded.message, action = excluded.action, updated_at = v_now
  returning id, (xmax = 0) into v_id, v_created;   -- xmax = 0 only on a fresh insert
  select * into a from alerts where id = v_id;
  return jsonb_build_object('alert', engine_alert_json(a), 'created', v_created);
end $$;

create function engine_mark_notified(p_id uuid) returns void
language sql as $$ update alerts set notified_at = engine_now() where id = p_id and notified_at is null $$;

create function engine_resolve_alerts(p jsonb) returns int
language plpgsql as $$
declare n int;
begin
  if not (p ? 'targetId' or p ? 'accountId' or p ? 'dedupeKey') then raise exception 'engine_resolve_alerts needs a filter'; end if;
  update alerts set resolved_at = engine_now()
  where resolved_at is null
    and (not p ? 'targetId' or target_id = (p ->> 'targetId')::uuid)
    and (not p ? 'accountId' or account_id = (p ->> 'accountId')::uuid)
    and (not p ? 'dedupeKey' or dedupe_key = p ->> 'dedupeKey');
  get diagnostics n = row_count;
  return n;
end $$;

create function engine_list_open_alerts(p_workspace_id uuid) returns setof jsonb
language sql stable as $$
  select engine_alert_json(a) from alerts a
  where a.resolved_at is null and (p_workspace_id is null or a.workspace_id = p_workspace_id)
  order by a.created_at, a.id
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'engine_transitions()', 'engine_now()', 'engine_ms(timestamptz)', 'engine_ts(bigint)', 'engine_now_ms()',
    'engine_derive_post_status(target_status[])', 'engine_refresh_post_status(uuid)',
    'engine_get_target(uuid)', 'engine_list_targets(jsonb)', 'engine_get_account(uuid)',
    'engine_update_target(uuid,jsonb,target_status,jsonb,text,actor_kind,uuid)',
    'engine_claim(uuid,int,text,bigint)', 'engine_record_attempt(jsonb)',
    'engine_set_account_status(uuid,account_status,actor_kind,uuid)', 'engine_take_tokens(jsonb)',
    'engine_alert_json(alerts)', 'engine_open_alert(jsonb)', 'engine_mark_notified(uuid)',
    'engine_resolve_alerts(jsonb)', 'engine_list_open_alerts(uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
