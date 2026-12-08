-- Smaller fixes to the API and webhooks (0042, 0043) from a second review. 0043 is applied, so this replaces
-- its functions in place; signatures and grants are unchanged.
--
-- 1. Making a key, adding a webhook address and turning one back on lock the holds row and the actor's
--    membership before reading the role, so a demotion during the wait is seen and cannot happen mid-change.
-- 2. webhook_claim: a business's turn order uses the latest last claim across every address it has had,
--    counting an address never claimed from when it was added, so a new address does not jump the queue.
-- 3. webhook_claim marks only the live addresses it just claimed, not every address of the business.
-- 4. The product is now Own Your Post: webhook_send_test's test message and webhook_record's alert for a
--    turned-off address say so. Nothing else in them changes.

create or replace function api_key_create(p_actor uuid, p_workspace_id uuid, p_label text, p_scope text, p_key_sha256 text, p_prefix text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role;
  v_id uuid;
begin
  -- Lock first, read after: the holds row and the actor's membership are held until this commits, so neither
  -- the setting nor the actor's role can change between the check and the change it allows.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
  -- Read and lock in one step: a row that appears after a separate lock would not be locked at all.
  select role into v_role from memberships where user_id = p_actor and workspace_id = p_workspace_id for share;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  if coalesce(p_scope, '') not in ('read', 'read_write') then raise exception 'bad_scope'; end if;
  if length(trim(coalesce(p_label, ''))) not between 1 and 60 then raise exception 'bad_label'; end if;
  perform 1 from workspaces where id = p_workspace_id for update;   -- one maker at a time, so the cap holds
  if (select count(*) from api_keys where workspace_id = p_workspace_id and revoked_at is null) >= 20 then raise exception 'too_many_keys'; end if;
  insert into api_keys (workspace_id, label, key_sha256, prefix, scope, created_by)
    values (p_workspace_id, trim(p_label), lower(p_key_sha256), p_prefix, p_scope, p_actor) returning id into v_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'api_key.create', 'api_key', v_id,
      jsonb_build_object('label', trim(p_label), 'scope', p_scope, 'prefix', p_prefix)
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;

create or replace function webhook_endpoint_create(p_actor uuid, p_workspace_id uuid, p_id uuid, p_url text, p_events text[], p_secret_ciphertext text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role;
begin
  -- Lock first, read after: the holds row and the actor's membership are held until this commits, so neither
  -- the setting nor the actor's role can change between the check and the change it allows.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
  -- Read and lock in one step: a row that appears after a separate lock would not be locked at all.
  select role into v_role from memberships where user_id = p_actor and workspace_id = p_workspace_id for share;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  perform 1 from workspaces where id = p_workspace_id for update;   -- one maker at a time, so the cap holds
  if (select count(*) from webhook_endpoints where workspace_id = p_workspace_id and removed_at is null) >= 10 then raise exception 'too_many_endpoints'; end if;
  if p_url is null or length(p_url) > 500 or p_url !~ '^https://[^\s/?#@]+(/[^\s]*)?$' then raise exception 'bad_url'; end if;
  if p_events is null or cardinality(p_events) = 0
     or not (p_events <@ array['post.published', 'post.failed', 'post.needs_approval', 'account.needs_reconnect']::text[]) then
    raise exception 'bad_events';
  end if;
  insert into webhook_endpoints (id, workspace_id, url, events, secret_ciphertext, created_by)
    values (p_id, p_workspace_id, p_url, (select array_agg(distinct e order by e) from unnest(p_events) e), p_secret_ciphertext, p_actor);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'webhook.create', 'webhook_endpoint', p_id,
      -- The host only: a path or query can carry the receiver's own secret, and the audit log is permanent.
      jsonb_build_object('host', substring(p_url from '^https://([^/?#]+)'), 'events', p_events)
    from workspaces w where w.id = p_workspace_id;
end $$;

create or replace function webhook_endpoint_enable(p_actor uuid, p_workspace_id uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role;
begin
  -- Lock first, read after: the holds row and the actor's membership are held until this commits, so neither
  -- the setting nor the actor's role can change between the check and the change it allows.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
  -- Read and lock in one step: a row that appears after a separate lock would not be locked at all.
  select role into v_role from memberships where user_id = p_actor and workspace_id = p_workspace_id for share;
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if v_role <> 'owner' and owner_must_approve(p_workspace_id) then raise exception 'owner_only'; end if;
  update webhook_endpoints set disabled_at = null, disabled_reason = null, failures = 0, failing_since = null
    where id = p_id and workspace_id = p_workspace_id and removed_at is null and disabled_at is not null;
  if not found then raise exception 'unknown_endpoint'; end if;
  perform engine_resolve_alerts(jsonb_build_object('dedupeKey', 'webhook:' || p_id));
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'webhook.enable', 'webhook_endpoint', p_id from workspaces w where w.id = p_workspace_id;
end $$;

-- Up to p_limit due deliveries, each locked for two minutes with its attempt counted. Each business's
-- deliveries are ranked oldest first, and the claim takes every business's first, then every business's
-- second, and so on; within a turn, the business served longest ago goes first. Every due delivery is ranked
-- before rows locked by another run are skipped. Returns the endpoint's address and sealed secret with each.
create or replace function webhook_claim(p_limit integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 1), 1), 50);
  v jsonb;
begin
  with served as (
    -- When each business was last served, across every address it has had (a removed or turned-off address
    -- keeps its mark, so removing it does not hand the business an early turn). An address never claimed counts
    -- from when it was added, so a new address does not jump ahead of a business that has waited longer.
    select workspace_id, max(coalesce(last_claimed_at, created_at)) as at
    from webhook_endpoints
    group by workspace_id
  ), ranked as (
    select d.id, d.next_attempt_at,
      row_number() over (partition by e.workspace_id order by d.next_attempt_at, d.id) as turn,
      s.at as served
    from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
      join served s on s.workspace_id = e.workspace_id
    where d.status = 'pending' and d.next_attempt_at <= engine_now()
      and (d.locked_until is null or d.locked_until < engine_now())
      and e.removed_at is null and e.disabled_at is null
  ), due as (
    select d.id from webhook_deliveries d join ranked r on r.id = d.id
    -- Checked again on the locked row: a late webhook_record may have pushed this one back since it was ranked.
    where d.status = 'pending' and d.next_attempt_at <= engine_now() and (d.locked_until is null or d.locked_until < engine_now())
    order by r.turn, r.served, r.next_attempt_at, d.id
    limit v_limit
    for update of d skip locked
  ), claimed as (
    update webhook_deliveries d set locked_until = engine_now() + interval '2 minutes', attempts = d.attempts + 1, claim_token = gen_random_uuid()
    from due where d.id = due.id
    returning d.id, d.endpoint_id, d.event, d.payload, d.attempts, d.claim_token
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'claim', c.claim_token, 'endpointId', c.endpoint_id, 'event', c.event,
    'payload', c.payload, 'attempt', c.attempts, 'url', e.url, 'secret', e.secret_ciphertext)), '[]'::jsonb)
  into v
  from claimed c join webhook_endpoints e on e.id = c.endpoint_id;
  -- Only the live addresses just claimed are marked; "served" above takes the latest across a business's
  -- addresses, so one mark covers the whole business. Rows already locked (webhook_record locks the endpoint,
  -- then the delivery) are skipped, never waited for: waiting here while holding delivery locks could deadlock
  -- with it, and a missed mark only costs a turn.
  update webhook_endpoints set last_claimed_at = engine_now()
    where id in (select e.id from webhook_endpoints e
                 where e.id in (select (x->>'endpointId')::uuid from jsonb_array_elements(v) x)
                   and e.removed_at is null and e.disabled_at is null
                 for update skip locked);
  return v;
end $$;

-- Unchanged from 0042 apart from the product name in the test message.
create or replace function webhook_send_test(p_actor uuid, p_workspace_id uuid, p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_event uuid := gen_random_uuid();
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  perform 1 from webhook_endpoints where id = p_id and workspace_id = p_workspace_id and removed_at is null and disabled_at is null;
  if not found then raise exception 'unknown_endpoint'; end if;
  insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload)
    values (p_id, 'webhook.test', 'webhook.test:' || v_event, jsonb_build_object('id', v_event, 'type', 'webhook.test',
      'createdAt', api_iso(engine_now()), 'businessId', p_workspace_id, 'data', jsonb_build_object('message', 'A test event from Own Your Post.')))
    returning id into v_id;
  return v_id;
end $$;

-- Unchanged from 0042 apart from the product name in the alert.
create or replace function webhook_record(p_delivery_id uuid, p_claim uuid, p_ok boolean, p_status integer, p_error text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  d webhook_deliveries;
  e webhook_endpoints;
  v_backoff interval[] := array['1 minute', '5 minutes', '30 minutes', '2 hours', '6 hours', '12 hours', '24 hours']::interval[];
begin
  -- The endpoint first, then the delivery: the same order as webhook_endpoint_remove, so the two never deadlock.
  perform 1 from webhook_endpoints where id = (select endpoint_id from webhook_deliveries where id = p_delivery_id) for update;
  select * into d from webhook_deliveries where id = p_delivery_id for update;
  if not found or d.status <> 'pending' or d.claim_token is null or d.claim_token is distinct from p_claim then return false; end if;
  if p_ok then
    update webhook_deliveries set status = 'delivered', delivered_at = engine_now(), last_status = p_status, last_error = null,
      locked_until = null, claim_token = null
      where id = d.id;
    update webhook_endpoints set failures = 0, failing_since = null where id = d.endpoint_id;
    return true;
  end if;
  update webhook_deliveries set
    last_status = p_status, last_error = left(coalesce(p_error, 'Failed.'), 300), locked_until = null, claim_token = null,
    status = case when d.attempts >= 8 then 'gave_up' else 'pending' end,
    next_attempt_at = engine_now() + coalesce(v_backoff[greatest(d.attempts, 1)], interval '24 hours')
    where id = d.id;
  update webhook_endpoints set failures = failures + 1, failing_since = coalesce(failing_since, engine_now())
    where id = d.endpoint_id returning * into e;
  if e.disabled_at is null and e.removed_at is null and e.failures >= 15 and e.failing_since < engine_now() - interval '1 day' then
    update webhook_endpoints set disabled_at = engine_now(), disabled_reason = 'Failed 15 times in a row for more than a day.' where id = e.id;
    perform engine_open_alert(jsonb_build_object(
      'workspaceId', e.workspace_id, 'accountId', null, 'targetId', null, 'dedupeKey', 'webhook:' || e.id,
      'severity', 'amber', 'code', 'webhook.disabled',
      'message', 'Own Your Post stopped sending events to ' || substring(e.url from '^https://([^/]+)') || ' because it kept failing for more than a day.',
      'action', 'Fix the address, then turn it back on under Settings, API and webhooks.'));
  end if;
  return true;
end $$;
