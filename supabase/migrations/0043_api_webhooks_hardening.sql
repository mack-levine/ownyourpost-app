-- Fixes to the public API and webhooks (0042) from a security review after it reached staging.
-- 0042 is already applied, so this replaces its functions in place; signatures and grants are unchanged.
--
-- 1. Where the owner must approve (owner_must_approve), only the owner may make an API key, add a webhook
--    address or turn one back on: the same rule as connecting an account. Revoking and removing stay open
--    to admins, since they only take access away. The check locks the holds row first, so it cannot read the
--    setting just before an owner's change to it commits.
-- 2. webhook_claim_live: the sender asks, after looking up the address and right before opening the request,
--    whether its claim and the address are still live, so a delivery claimed just before its address was
--    removed or turned off is not sent. webhook_release gives back an attempt that was claimed but not sent.
-- 3. webhook_claim takes the oldest due deliveries of each business in turn, and the businesses served longest
--    ago first, so one business with a long queue cannot hold up everyone else's events.

alter table webhook_endpoints add column if not exists last_claimed_at timestamptz;

create or replace function api_key_create(p_actor uuid, p_workspace_id uuid, p_label text, p_scope text, p_key_sha256 text, p_prefix text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  -- Wait for any change to the holds in flight, so the check reads the setting as it is now committed.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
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
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  -- Wait for any change to the holds in flight, so the check reads the setting as it is now committed.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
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
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  -- Wait for any change to the holds in flight, so the check reads the setting as it is now committed.
  perform 1 from workspace_holds where workspace_id = p_workspace_id for share;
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
-- second, and so on; within a turn, the business whose addresses were claimed for longest ago goes first, so
-- businesses take turns across runs too. Every due delivery is ranked before rows locked by another run are
-- skipped, so two runs at once never leave each other empty-handed. Returns the endpoint's address and sealed
-- secret with each.
create or replace function webhook_claim(p_limit integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 1), 1), 50);
  v jsonb;
begin
  with ranked as (
    select d.id, d.next_attempt_at,
      row_number() over (partition by e.workspace_id order by d.next_attempt_at, d.id) as turn,
      max(e.last_claimed_at) over (partition by e.workspace_id) as served
    from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
    where d.status = 'pending' and d.next_attempt_at <= engine_now()
      and (d.locked_until is null or d.locked_until < engine_now())
      and e.removed_at is null and e.disabled_at is null
  ), due as (
    select d.id from webhook_deliveries d join ranked r on r.id = d.id
    -- Checked again on the locked row: a late webhook_record may have pushed this one back since it was ranked.
    where d.status = 'pending' and d.next_attempt_at <= engine_now() and (d.locked_until is null or d.locked_until < engine_now())
    order by r.turn, r.served nulls first, r.next_attempt_at, d.id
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
  -- Every address of each business served counts as served, so a business with many addresses gets one turn.
  -- Rows already locked (webhook_record locks the endpoint, then the delivery) are skipped, never waited for:
  -- waiting here while holding delivery locks could deadlock with it, and a missed mark only costs a turn.
  update webhook_endpoints set last_claimed_at = engine_now()
    where id in (select e.id from webhook_endpoints e
                 where e.workspace_id in (select w.workspace_id from webhook_endpoints w
                                          where w.id in (select (x->>'endpointId')::uuid from jsonb_array_elements(v) x))
                 for update skip locked);
  return v;
end $$;

-- Asked by the sender right before each request: is this claim still the current one, its lock not run out,
-- and its address neither removed nor turned off? Removing an address clears the claims of its waiting
-- deliveries (webhook_endpoint_remove), so a removal that lands first is always seen here.
create function webhook_claim_live(p_delivery_id uuid, p_claim uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
    where d.id = p_delivery_id and d.status = 'pending'
      and d.claim_token is not null and d.claim_token = p_claim
      and d.locked_until > engine_now()
      and e.removed_at is null and e.disabled_at is null
  );
$$;

-- Gives back a claimed attempt that was not sent (the address went away, or the check could not be made), so
-- it does not count toward the eight. Only the holder of the current claim can.
create function webhook_release(p_delivery_id uuid, p_claim uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update webhook_deliveries set attempts = greatest(attempts - 1, 0), locked_until = null, claim_token = null
    where id = p_delivery_id and status = 'pending' and claim_token is not null and claim_token = p_claim;
  return found;
end $$;

revoke all on function webhook_claim_live(uuid, uuid) from public, anon, authenticated;
grant execute on function webhook_claim_live(uuid, uuid) to service_role;
revoke all on function webhook_release(uuid, uuid) from public, anon, authenticated;
grant execute on function webhook_release(uuid, uuid) to service_role;
