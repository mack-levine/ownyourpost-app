-- Migration 0042 (2026-12-02): a public REST API with per-business keys, and outgoing webhooks
-- (The owner approved closing the Postiz gaps on 2026-12-02; docs/api.md, docs/decisions.md).
--
-- API keys
--   An owner or admin makes a key for one business, read or read-write. Only its SHA-256 is stored; the key is
--   shown once. A key works only while the person who made it is still an owner or admin of that business.
--   Every call is counted per key per minute (120 calls, 30 of them writes). A key acts through the same
--   functions as a person, with three things it can never do: approve (every post with a time waits for
--   approval), agree to TikTok's terms (automatic TikTok accounts are refused), or record child consent
--   (p_child_ok is always false). It cannot delete a post, disconnect an account or touch billing either:
--   there is simply no function for those.
--
-- Webhooks
--   An owner or admin adds an https address for a business and picks events. Each endpoint has its own secret,
--   sealed by the app (token-box) because signing needs the secret itself. Triggers on post_targets and
--   social_accounts queue one delivery per endpoint; a trigger never fails the change that fired it. The app
--   sends them (/api/webhooks/deliver, through safe-fetch), retries with backoff for about two days, and an
--   endpoint that has failed 15 times in a row over more than a day is turned off, with an alert.
--
-- The placeholder tables api_keys, webhook_endpoints and webhook_deliveries from 0001 were never used.
-- They are replaced; the migration refuses to run if any of them holds a row.

do $$
begin
  if exists (select 1 from webhook_deliveries) or exists (select 1 from webhook_endpoints) or exists (select 1 from api_keys) then
    raise exception 'api_keys or webhook tables hold rows; migration 0042 expects the unused 0001 placeholders to be empty';
  end if;
end $$;
drop table webhook_deliveries;
drop table webhook_endpoints;
drop table api_keys;

-- ---------- Tables (service role only: no policies, nothing granted to members or visitors) ----------

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  label text not null check (length(trim(label)) between 1 and 60),
  key_sha256 text not null unique check (key_sha256 ~ '^[0-9a-f]{64}$'),
  prefix text not null check (prefix ~ '^sst_[A-Za-z0-9_-]{4,12}$'),
  scope text not null check (scope in ('read', 'read_write')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  last_used_at timestamptz
);
create index api_keys_live_by_workspace on api_keys (workspace_id) where revoked_at is null;

create table api_key_usage (
  key_id uuid not null references api_keys(id),
  minute timestamptz not null,
  requests integer not null default 0,
  writes integer not null default 0,
  primary key (key_id, minute)
);

create table webhook_endpoints (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id),
  url text not null check (length(url) <= 500 and url ~ '^https://[^\s/?#@]+(/[^\s]*)?$'),
  events text[] not null check (cardinality(events) between 1 and 4
    and events <@ array['post.published', 'post.failed', 'post.needs_approval', 'account.needs_reconnect']::text[]),
  secret_ciphertext text not null check (length(secret_ciphertext) between 10 and 1000),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  failures integer not null default 0,          -- attempts in a row that failed
  failing_since timestamptz,                    -- first of those attempts
  disabled_at timestamptz,
  disabled_reason text,
  removed_at timestamptz,
  removed_by uuid references auth.users(id)
);
create index webhook_endpoints_live on webhook_endpoints (workspace_id) where removed_at is null;

create table webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references webhook_endpoints(id),
  event text not null,
  dedupe_key text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'gave_up')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  claim_token uuid,                             -- the runner that holds the current attempt
  last_status integer,
  last_error text check (length(last_error) <= 300),
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (endpoint_id, dedupe_key)
);
create index webhook_deliveries_due on webhook_deliveries (next_attempt_at) where status = 'pending';
create index webhook_deliveries_by_endpoint on webhook_deliveries (endpoint_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['api_keys', 'api_key_usage', 'webhook_endpoints', 'webhook_deliveries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end $$;

-- ---------- Keys: made and revoked by an owner or admin ----------

create function api_key_create(p_actor uuid, p_workspace_id uuid, p_label text, p_scope text, p_key_sha256 text, p_prefix text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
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

create function api_key_revoke(p_actor uuid, p_workspace_id uuid, p_key_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  update api_keys set revoked_at = engine_now(), revoked_by = p_actor
    where id = p_key_id and workspace_id = p_workspace_id and revoked_at is null;
  if not found then raise exception 'unknown_key'; end if;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'api_key.revoke', 'api_key', p_key_id from workspaces w where w.id = p_workspace_id;
end $$;

-- ---------- Using a key ----------

-- The key a call presents, counted against its limits. Null for a key that is unknown, revoked, or whose maker
-- is no longer an owner or admin of the business. Otherwise {keyId, workspaceId, scope}, or {error} with
-- 'rate_limited' (and retryAfter, in seconds) or 'read_only'.
create function api_key_use(p_key_hash text, p_write boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k api_keys;
  v_role member_role;
  v_minute timestamptz := date_trunc('minute', engine_now());
  u api_key_usage;
begin
  if coalesce(p_key_hash, '') !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into k from api_keys where key_sha256 = p_key_hash and revoked_at is null;
  if not found then return null; end if;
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

-- Every API function checks the key again: still live, its maker still an owner or admin, the right scope.
create function api_key_row(p_key_id uuid, p_write boolean) returns api_keys
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys;
  v_role member_role;
begin
  select * into k from api_keys where id = p_key_id and revoked_at is null;
  if not found then raise exception 'unknown_key'; end if;
  v_role := actor_role(k.created_by, k.workspace_id);
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'unknown_key'; end if;
  if p_write and k.scope <> 'read_write' then raise exception 'read_only'; end if;
  return k;
end $$;

create function api_iso(t timestamptz) returns text language sql immutable as $$
  select case when t is null then null else to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
$$;

-- One post as the API shows it: its words, time and every account it goes to, with that account's status and
-- the live link once it is up. Never a token, a photo address or a member.
create function api_post_json(p_post_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', p.id,
    'status', p.status,
    'caption', p.base_caption,
    'scheduledAt', api_iso(p.scheduled_at),
    'timezone', p.scheduled_tz,
    'label', p.campaign,
    'createdAt', api_iso(p.created_at),
    'media', coalesce((select jsonb_agg(pm.asset_id order by pm.position) from post_media pm where pm.post_id = p.id), '[]'::jsonb),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'accountId', a.id,
        'platform', a.platform,
        'handle', a.handle,
        'postedBy', case when a.publish_mode = 'auto' then 'sentstamp' else 'by_hand' end,
        'status', case when t.status = 'cancelled' and t.scheduled_in_app is not null then 'scheduled_in_app' else t.status::text end,
        'scheduledInApp', t.scheduled_in_app,
        'caption', coalesce(nullif(t.overrides ->> 'caption', ''), p.base_caption),
        'publishedAt', api_iso(t.published_at),
        'link', t.permalink,
        'problem', case when t.status in ('failed', 'at_risk') then t.last_error_message end
      ) order by a.platform, a.handle)
      from post_targets t join social_accounts a on a.id = t.account_id
      where t.post_id = p.id), '[]'::jsonb))
  from posts p where p.id = p_post_id
$$;

create function api_list_accounts(p_key_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'platform', a.platform, 'handle', a.handle, 'name', a.display_name,
      'postedBy', case when a.publish_mode = 'auto' then 'sentstamp' else 'by_hand' end,
      'needsReconnect', a.status in ('needs_reauth', 'revoked')
    ) order by a.platform, a.handle)
    from social_accounts a where a.workspace_id = k.workspace_id and a.removed_at is null), '[]'::jsonb);
end $$;

-- Posts timed in [p_from, p_to), posts that went out in it, and drafts with no time made in it. At most 200;
-- 'truncated' says when more were left out. The window is at most 93 days.
create function api_list_posts(p_key_id uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '93 days' then raise exception 'bad_range'; end if;
  return (with r as (
      select p.id, coalesce(p.scheduled_at, (select min(t.published_at) from post_targets t where t.post_id = p.id), p.created_at) as sort_at
      from posts p
      where p.workspace_id = k.workspace_id and p.deleted_at is null
        and ((p.scheduled_at >= p_from and p.scheduled_at < p_to)
          or exists (select 1 from post_targets t where t.post_id = p.id and t.published_at >= p_from and t.published_at < p_to)
          or (p.scheduled_at is null and p.created_at >= p_from and p.created_at < p_to))
      order by sort_at, p.id
      limit 201
    ), n as (select row_number() over (order by sort_at, id) as i, r.* from r)
    select jsonb_build_object(
      'truncated', exists (select 1 from n where i > 200),
      'posts', coalesce((select jsonb_agg(api_post_json(n.id) order by i) from n where i <= 200), '[]'::jsonb)));
end $$;

create function api_get_post(p_key_id uuid, p_post_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  perform 1 from posts where id = p_post_id and workspace_id = k.workspace_id and deleted_at is null;
  if not found then raise exception 'unknown_post'; end if;
  return api_post_json(p_post_id);
end $$;

-- Type, size and shape of the business's own photos and videos, so the app can pick each platform's post type.
create function api_media_info(p_key_id uuid, p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, false);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'mime', m.mime, 'width', m.width, 'height', m.height, 'bytes', m.bytes,
      'durationMs', m.duration_ms, 'altText', m.alt_text))
    from media_assets m where m.workspace_id = k.workspace_id and m.id = any(coalesce(p_ids, '{}'))), '[]'::jsonb);
end $$;

-- A draft (no time) or a post with a time, which always waits for a person's approval. Goes through create_post,
-- so the business's holds, the photo rules and the child-consent rule apply exactly as in the app.
create function api_create_post(p_key_id uuid, p_caption text, p_scheduled_at timestamptz, p_targets jsonb, p_media uuid[] default '{}')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, true);
  v_tz text;
  v_targets jsonb := '[]'::jsonb;
  v_post uuid;
  t jsonb;
  a social_accounts;
begin
  if length(trim(coalesce(p_caption, ''))) = 0 then raise exception 'empty_caption'; end if;
  if length(p_caption) > 10000 then raise exception 'caption_too_long'; end if;
  if jsonb_typeof(p_targets) <> 'array' or jsonb_array_length(p_targets) = 0 then raise exception 'no_accounts'; end if;
  if jsonb_array_length(p_targets) > 20 then raise exception 'too_many_accounts'; end if;
  for t in select * from jsonb_array_elements(p_targets) loop
    if jsonb_typeof(t) <> 'object' or coalesce(t ->> 'accountId', '') !~ '^[0-9a-fA-F-]{36}$' then raise exception 'unknown_account'; end if;
    if t ? 'caption' and (jsonb_typeof(t -> 'caption') <> 'string' or length(t ->> 'caption') > 10000) then raise exception 'bad_caption'; end if;
    if coalesce(t ->> 'postType', 'text') not in ('text', 'feed_image', 'carousel', 'reel_short', 'video', 'pin', 'thread', 'local_post') then
      raise exception 'bad_post_type';
    end if;
    -- Locked until the post is saved, so a sign-in cannot switch the account to automatic in between.
    select * into a from social_accounts where id = (t ->> 'accountId')::uuid and workspace_id = k.workspace_id and removed_at is null for share;
    if a.id is null then raise exception 'unknown_account'; end if;
    -- Posting to TikTok from SentStamp needs a person to agree to TikTok's terms for each post.
    if a.platform = 'tiktok' and a.publish_mode = 'auto' then raise exception 'tiktok_needs_person'; end if;
    v_targets := v_targets || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'accountId', a.id, 'postType', coalesce(t ->> 'postType', 'text'),
      'caption', nullif(trim(coalesce(t ->> 'caption', '')), ''))));
  end loop;
  select timezone into v_tz from workspaces where id = k.workspace_id;

  v_post := create_post(k.created_by, k.workspace_id, p_caption, p_scheduled_at, v_tz, v_targets,
    coalesce(p_media, '{}'), false, true);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, k.workspace_id, 'api_key', k.id, 'api.post.create', 'post', v_post,
      jsonb_build_object('key', k.prefix, 'targets', jsonb_array_length(v_targets), 'photos', cardinality(coalesce(p_media, '{}')),
        'scheduled', p_scheduled_at is not null)
    from workspaces w where w.id = k.workspace_id;
  return v_post;
end $$;

-- Cancels what is still waiting on a post (draft, approval, scheduled, your turn). What went out stays, and the
-- post stays on record. Refused while any part of it is going out, and, where the business's hold says
-- everything waits for the owner, once a person has approved or scheduled any part of it.
create function api_cancel_post(p_key_id uuid, p_post_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, true);
  cur post_targets;
  n integer := 0;
begin
  perform 1 from posts where id = p_post_id and workspace_id = k.workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  if exists (select 1 from post_targets where post_id = p_post_id and status in ('publishing', 'outcome_unknown', 'platform_processing')) then
    raise exception 'post_in_flight';
  end if;
  -- Where everything waits for the owner, what a person approved stays until a person changes it.
  if owner_must_approve(k.workspace_id) and exists (select 1 from post_targets where post_id = p_post_id
       and status in ('approved', 'scheduled', 'at_risk', 'awaiting_owner')) then
    raise exception 'owner_must_approve';
  end if;
  for cur in select * from post_targets where post_id = p_post_id
             and status in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner') loop
    if not move_target(cur.id, 'cancelled', '{}'::jsonb, 'cancelled through the API', k.created_by) then raise exception 'post_changed'; end if;
    perform engine_resolve_alerts(jsonb_build_object('targetId', cur.id));
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'nothing_waiting'; end if;
  perform engine_refresh_post_status(p_post_id);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, k.workspace_id, 'api_key', k.id, 'api.post.cancel', 'post', p_post_id, jsonb_build_object('key', k.prefix, 'cancelled', n)
    from workspaces w where w.id = k.workspace_id;
  return n;
end $$;

-- A photo the app has already stored under this business's folder. JPEG or PNG, at most 4,000,000 bytes.
-- It carries no child consent: a person gives that in the app.
create function api_add_media(
  p_key_id uuid, p_asset_id uuid, p_storage_key text, p_mime text, p_bytes bigint, p_width integer, p_height integer,
  p_checksum text, p_alt text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, true);
begin
  if p_mime not in ('image/jpeg', 'image/png') then raise exception 'photo_type'; end if;
  if coalesce(p_bytes, 0) < 1 or p_bytes > 4000000 then raise exception 'photo_too_big'; end if;
  if coalesce(p_width, 0) < 1 or coalesce(p_height, 0) < 1 then raise exception 'photo_shape'; end if;
  if length(coalesce(p_alt, '')) > 1000 then raise exception 'alt_too_long'; end if;
  if coalesce(p_checksum, '') !~ '^[0-9a-f]{64}$' then raise exception 'bad_checksum'; end if;
  if left(coalesce(p_storage_key, ''), length('ws/' || k.workspace_id || '/originals/' || p_asset_id || '/'))
       <> 'ws/' || k.workspace_id || '/originals/' || p_asset_id || '/' then
    raise exception 'bad_storage_key';
  end if;
  insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, alt_text, source)
    values (p_asset_id, k.workspace_id, p_storage_key, p_checksum, p_mime, p_width, p_height, p_bytes, nullif(trim(coalesce(p_alt, '')), ''), 'imported');
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, k.workspace_id, 'api_key', k.id, 'api.media.add', 'media_asset', p_asset_id,
      jsonb_build_object('key', k.prefix, 'mime', p_mime, 'bytes', p_bytes)
    from workspaces w where w.id = k.workspace_id;
end $$;

-- ---------- Webhook endpoints: added, removed and turned back on by an owner or admin ----------

create function webhook_endpoint_create(p_actor uuid, p_workspace_id uuid, p_id uuid, p_url text, p_events text[], p_secret_ciphertext text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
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

create function webhook_endpoint_remove(p_actor uuid, p_workspace_id uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  update webhook_endpoints set removed_at = engine_now(), removed_by = p_actor
    where id = p_id and workspace_id = p_workspace_id and removed_at is null;
  if not found then raise exception 'unknown_endpoint'; end if;
  update webhook_deliveries set status = 'gave_up', last_error = 'The address was removed.', locked_until = null, claim_token = null
    where endpoint_id = p_id and status = 'pending';
  perform engine_resolve_alerts(jsonb_build_object('dedupeKey', 'webhook:' || p_id));
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'webhook.remove', 'webhook_endpoint', p_id from workspaces w where w.id = p_workspace_id;
end $$;

create function webhook_endpoint_enable(p_actor uuid, p_workspace_id uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  update webhook_endpoints set disabled_at = null, disabled_reason = null, failures = 0, failing_since = null
    where id = p_id and workspace_id = p_workspace_id and removed_at is null and disabled_at is not null;
  if not found then raise exception 'unknown_endpoint'; end if;
  perform engine_resolve_alerts(jsonb_build_object('dedupeKey', 'webhook:' || p_id));
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'webhook.enable', 'webhook_endpoint', p_id from workspaces w where w.id = p_workspace_id;
end $$;

-- A test event, sent like any other. Returns the delivery's id.
create function webhook_send_test(p_actor uuid, p_workspace_id uuid, p_id uuid) returns uuid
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
      'createdAt', api_iso(engine_now()), 'businessId', p_workspace_id, 'data', jsonb_build_object('message', 'A test event from SentStamp.')))
    returning id into v_id;
  return v_id;
end $$;

-- Sends a delivery that gave up once more, with the same event id, so a receiver that already has it can skip it.
create function webhook_redeliver(p_actor uuid, p_workspace_id uuid, p_delivery_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  update webhook_deliveries d set status = 'pending', attempts = 0, next_attempt_at = engine_now(), locked_until = null, claim_token = null
    from webhook_endpoints e
    where d.id = p_delivery_id and e.id = d.endpoint_id and e.workspace_id = p_workspace_id and e.removed_at is null and d.status = 'gave_up';
  if not found then raise exception 'unknown_delivery'; end if;
end $$;

-- ---------- Events: queued by triggers ----------

-- One delivery per live endpoint of the business that wants this event. The same dedupe key is queued once.
create function webhook_enqueue(p_workspace_id uuid, p_event text, p_dedupe text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_event uuid := gen_random_uuid();
begin
  insert into webhook_deliveries (endpoint_id, event, dedupe_key, payload)
    select e.id, p_event, p_dedupe, jsonb_build_object('id', v_event, 'type', p_event, 'createdAt', api_iso(engine_now()),
      'businessId', p_workspace_id, 'data', p_data)
    from webhook_endpoints e
    where e.workspace_id = p_workspace_id and e.removed_at is null and e.disabled_at is null and p_event = any(e.events)
  on conflict (endpoint_id, dedupe_key) do nothing;
end $$;

-- post.published and post.failed once per account the post goes to; post.needs_approval once per post for
-- each change that sends it for approval. Errors are logged and swallowed: a webhook never stops a post.
create function webhook_on_target() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_event text;
  p posts;
  a social_accounts;
  v_app text;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return null; end if;
  v_event := case new.status when 'published' then 'post.published' when 'failed' then 'post.failed'
                             when 'pending_approval' then 'post.needs_approval' end;
  if v_event is null then return null; end if;
  begin
    select * into p from posts where id = new.post_id;
    if not exists (select 1 from webhook_endpoints e where e.workspace_id = p.workspace_id and e.removed_at is null
                   and e.disabled_at is null and v_event = any(e.events)) then
      return null;
    end if;
    select * into a from social_accounts where id = new.account_id;
    select value into v_app from engine_config where key = 'app_url';
    if v_event = 'post.needs_approval' then
      perform webhook_enqueue(p.workspace_id, v_event, v_event || ':' || p.id || ':' || txid_current(), jsonb_build_object(
        'postId', p.id, 'caption', left(p.base_caption, 500), 'scheduledAt', api_iso(p.scheduled_at),
        'appLink', case when v_app is not null then v_app || '/w/' || p.workspace_id || '/posts/' || p.id end));
    else
      perform webhook_enqueue(p.workspace_id, v_event, v_event || ':' || new.id || ':' || txid_current(), jsonb_build_object(
        'postId', p.id,
        'account', jsonb_build_object('id', a.id, 'platform', a.platform, 'handle', a.handle),
        'status', new.status,
        'scheduledAt', api_iso(p.scheduled_at),
        'publishedAt', api_iso(new.published_at),
        'link', new.permalink,
        'problem', case when new.status = 'failed' then new.last_error_message end,
        'appLink', case when v_app is not null then v_app || '/w/' || p.workspace_id || '/posts/' || p.id end));
    end if;
  exception when others then
    raise warning 'webhook_on_target: %', sqlerrm;
  end;
  return null;
end $$;

create trigger post_targets_webhooks after insert or update of status on post_targets
  for each row execute function webhook_on_target();

create function webhook_on_account() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status not in ('needs_reauth', 'revoked') or old.status in ('needs_reauth', 'revoked') then return null; end if;
  begin
    perform webhook_enqueue(new.workspace_id, 'account.needs_reconnect', 'account.needs_reconnect:' || new.id || ':' || txid_current(),
      jsonb_build_object('account', jsonb_build_object('id', new.id, 'platform', new.platform, 'handle', new.handle), 'status', new.status));
  exception when others then
    raise warning 'webhook_on_account: %', sqlerrm;
  end;
  return null;
end $$;

create trigger social_accounts_webhooks after update of status on social_accounts
  for each row execute function webhook_on_account();

-- ---------- Sending: claimed and recorded by the app's runner ----------

-- Up to p_limit due deliveries, each locked for two minutes with its attempt counted. Returns the endpoint's
-- address and sealed secret with each.
create function webhook_claim(p_limit integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v jsonb;
begin
  with due as (
    select d.id from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
    where d.status = 'pending' and d.next_attempt_at <= engine_now()
      and (d.locked_until is null or d.locked_until < engine_now())
      and e.removed_at is null and e.disabled_at is null
    order by d.next_attempt_at
    limit least(greatest(coalesce(p_limit, 1), 1), 50)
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
  return v;
end $$;

-- The result of one attempt. A failure is tried again after 1 minute, 5 and 30 minutes, then 2, 6, 12 and
-- 24 hours: eight attempts in all, about two days. Only the runner holding the current claim may record it, so
-- a late answer to an attempt whose lock ran out cannot overwrite a newer one. Returns whether it was recorded. An endpoint whose last 15 attempts failed, the first more
-- than a day ago, is turned off and the business gets an alert.
create function webhook_record(p_delivery_id uuid, p_claim uuid, p_ok boolean, p_status integer, p_error text) returns boolean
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
      'message', 'SentStamp stopped sending events to ' || substring(e.url from '^https://([^/]+)') || ' because it kept failing for more than a day.',
      'action', 'Fix the address, then turn it back on under Settings, API and webhooks.'));
  end if;
  return true;
end $$;

-- Every minute (pg_cron, below): ask the app to send what is due. Needs app_url, like engine_wake.
create function webhook_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_app text;
  v_secret text;
begin
  select value into v_app from engine_config where key = 'app_url';
  if v_app is null then return; end if;
  if not exists (select 1 from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
                 where d.status = 'pending' and d.next_attempt_at <= engine_now()
                   and (d.locked_until is null or d.locked_until < engine_now())
                   and e.removed_at is null and e.disabled_at is null) then
    return;
  end if;
  select value into v_secret from engine_config where key = 'runner_secret';
  perform net.http_post(url := v_app || '/api/webhooks/deliver', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sentstamp-runner', v_secret));
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'api_key_create(uuid,uuid,text,text,text,text)', 'api_key_revoke(uuid,uuid,uuid)', 'api_key_use(text,boolean)',
    'api_key_row(uuid,boolean)', 'api_post_json(uuid)', 'api_list_accounts(uuid)',
    'api_list_posts(uuid,timestamptz,timestamptz)', 'api_get_post(uuid,uuid)', 'api_create_post(uuid,text,timestamptz,jsonb,uuid[])',
    'api_cancel_post(uuid,uuid)', 'api_media_info(uuid,uuid[])', 'api_add_media(uuid,uuid,text,text,bigint,integer,integer,text,text)',
    'webhook_endpoint_create(uuid,uuid,uuid,text,text[],text)', 'webhook_endpoint_remove(uuid,uuid,uuid)',
    'webhook_endpoint_enable(uuid,uuid,uuid)', 'webhook_send_test(uuid,uuid,uuid)', 'webhook_redeliver(uuid,uuid,uuid)',
    'webhook_enqueue(uuid,text,text,jsonb)', 'webhook_claim(integer)', 'webhook_record(uuid,uuid,boolean,integer,text)', 'webhook_wake()',
    'webhook_on_target()', 'webhook_on_account()'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
  end loop;
  -- The app's routes and server actions call these with the service role. The rest are internal.
  foreach fn in array array[
    'api_key_create(uuid,uuid,text,text,text,text)', 'api_key_revoke(uuid,uuid,uuid)', 'api_key_use(text,boolean)',
    'api_list_accounts(uuid)', 'api_list_posts(uuid,timestamptz,timestamptz)', 'api_get_post(uuid,uuid)',
    'api_create_post(uuid,text,timestamptz,jsonb,uuid[])', 'api_cancel_post(uuid,uuid)', 'api_media_info(uuid,uuid[])',
    'api_add_media(uuid,uuid,text,text,bigint,integer,integer,text,text)',
    'webhook_endpoint_create(uuid,uuid,uuid,text,text[],text)', 'webhook_endpoint_remove(uuid,uuid,uuid)',
    'webhook_endpoint_enable(uuid,uuid,uuid)', 'webhook_send_test(uuid,uuid,uuid)', 'webhook_redeliver(uuid,uuid,uuid)',
    'webhook_claim(integer)', 'webhook_record(uuid,uuid,boolean,integer,text)'
  ] loop
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

-- The every-minute schedule needs pg_cron and pg_net, which Supabase has and the test database doesn't.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    perform cron.schedule('sentstamp-webhooks', '* * * * *', 'select public.webhook_wake()');
  end if;
end $$;
