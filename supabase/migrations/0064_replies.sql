-- Own Your Replies (2026-12-16). Spec: docs/replies.md. Contract with Own Your Email: docs/contracts/replies-v1.json.
--
-- A post's Instagram destination can carry one offer. Own Your Email hosts the offer page and owns every sign-up,
-- consent record and subscriber; this database keeps only the link, the offer's words and aggregate totals.
-- Two ways to get the link to people, never both on one destination:
--   link:   the owner pastes the link into the DM tool they already use. Own Your Post sees no comments or DMs.
--   native: one approved private reply to a comment that is exactly the keyword. Off unless the app enables it, and
--           only ever sent through the app's Meta adapter after a person approved the exact words.
--
-- Nothing here is filled in automatically for existing posts, and nothing changes publishing. Removing this
-- migration's objects (docs/replies.md, "Turning it off") leaves every other table as it was.

-- ---------- The connection to one Own Your Email brand and list ----------
create table email_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  email_origin text not null,                         -- e.g. https://mail.example.com; one of the app's trusted origins
  key_id text not null unique,                        -- Own Your Email's id for the signing key (not a secret)
  email_brand_name text not null,
  email_list_name text not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'revoked')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  revoked_at timestamptz
);
-- One live connection per business: a brand never follows the owner from one business to another.
create unique index email_connections_one_live on email_connections (workspace_id) where status <> 'revoked';

-- The signing secret, sealed by the app (AES-256-GCM, lib/token-box.ts) and bound to the connection id. Service only.
create table email_connection_secrets (
  connection_id uuid primary key references email_connections(id) on delete cascade,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

-- ---------- One offer per post destination ----------
create table reply_campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  target_id uuid not null references post_targets(id),
  connection_id uuid not null references email_connections(id),
  mode text not null check (mode in ('link', 'native')),
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'archived')),
  revision integer not null default 1,                -- bumps on any change to what people see or get
  offer jsonb not null,                               -- { name, title, body, resource_url, signup_text, signup }
  email_ref text,                                     -- Own Your Email's opaque campaign reference
  offer_url text,                                     -- the public link, for the provisioned revision
  provisioned_revision integer,
  keyword text,                                       -- native: the one word, upper-cased (see lib keyword rules)
  reply_text text,                                    -- native: the approved words, with {offer_link}
  expires_at timestamptz,                             -- native: no replies after this
  volume_cap integer check (volume_cap is null or volume_cap between 1 and 5000),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  approved_revision integer,
  approved_digest text,                               -- sha256 of exactly what was approved
  summary jsonb,                                      -- the last totals read from Own Your Email
  summary_as_of timestamptz,
  summary_checked_at timestamptz,
  summary_error text,                                 -- why the last read failed, in plain words; null when it worked
  native_matched integer not null default 0,
  native_accepted integer not null default 0,
  native_unknown integer not null default 0,
  native_failed integer not null default 0,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One way per destination: link or native, never both at once.
create unique index reply_campaigns_one_per_destination on reply_campaigns (target_id) where status <> 'archived';
create index reply_campaigns_by_workspace on reply_campaigns (workspace_id, created_at desc);

-- ---------- Native replies: comments received and replies to send (service only) ----------
-- Minimal: no comment text is kept, only the normalized single word it could match (null when it could not match
-- any keyword), and a keyed hash of the commenter's id. Kept 30 days (replies_prune).
create table reply_comment_events (
  id bigint generated always as identity primary key,
  provider_account_id text not null,                  -- the Instagram professional account the webhook named
  comment_id text not null,
  media_id text not null,
  actor_hash text not null,
  parent_id text,
  word text,
  from_owner boolean not null default false,
  created_time timestamptz,                           -- when the comment was made, if known
  received_at timestamptz not null default engine_now(),
  status text not null default 'received' check (status in ('received', 'quarantined', 'matched', 'ignored')),
  reason text,
  unique (provider_account_id, comment_id)
);
create index reply_comment_events_open on reply_comment_events (id) where status in ('received', 'quarantined');

create table reply_dispatches (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references reply_campaigns(id),
  workspace_id uuid not null references workspaces(id),
  target_id uuid not null references post_targets(id),
  revision integer not null,
  event_id bigint not null unique references reply_comment_events(id),
  provider_account_id text not null,
  comment_id text not null,
  actor_hash text not null,
  comment_created_at timestamptz not null,
  message_text text not null,
  status text not null default 'queued' check (status in ('queued', 'in_flight', 'accepted', 'rejected', 'unknown', 'skipped')),
  reason text,
  lease_owner text,
  lease_until timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default engine_now(),
  claimed_at timestamptz,
  provider_message_id text,
  created_at timestamptz not null default engine_now(),
  finished_at timestamptz,
  -- One private reply per comment, whatever rule revision or post copy it came through.
  unique (provider_account_id, comment_id),
  -- One reply per person per post.
  unique (target_id, actor_hash)
);
create index reply_dispatches_due on reply_dispatches (next_attempt_at) where status = 'queued';
create index reply_dispatches_budget on reply_dispatches (provider_account_id, claimed_at) where claimed_at is not null;

do $$
declare t text;
begin
  foreach t in array array['email_connections', 'email_connection_secrets', 'reply_campaigns', 'reply_comment_events', 'reply_dispatches'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end $$;
-- Members of the business see its connection and offers (names, links, totals). Secrets, comments and replies: service only.
grant select on email_connections, reply_campaigns to authenticated;
create policy member_read on email_connections for select to authenticated using (is_member(workspace_id));
create policy member_read on reply_campaigns for select to authenticated using (is_member(workspace_id));

-- ---------- Who may do what ----------
create function replies_may(p_actor uuid, p_workspace_id uuid, p_what text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(actor_role(p_actor, p_workspace_id) = any (case p_what
    when 'connect' then array['owner', 'admin']::member_role[]
    when 'draft' then array['owner', 'admin', 'editor']::member_role[]
    when 'approve' then array['owner', 'admin', 'approver']::member_role[]
    else array[]::member_role[] end), false)
$$;

create function replies_audit(p_actor uuid, p_workspace_id uuid, p_action text, p_subject uuid, p_after jsonb) returns void
language sql security definer set search_path = public as $$
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, case when p_actor is null then 'system' else 'user' end::actor_kind, p_actor, p_action, 'reply_campaign', p_subject, p_after
    from workspaces w where w.id = p_workspace_id
$$;

-- ---------- Connection ----------
-- The app has already traded the one-time code with Own Your Email and sealed the secret. This records it, pending
-- until a person here has seen the brand's name and confirmed.
create function replies_connection_begin(p_actor uuid, p_workspace_id uuid, p_origin text, p_key_id text, p_ciphertext text, p_brand text, p_list text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not replies_may(p_actor, p_workspace_id, 'connect') then raise exception 'not_allowed'; end if;
  if exists (select 1 from email_connections where workspace_id = p_workspace_id and status <> 'revoked') then raise exception 'already_connected'; end if;
  if coalesce(p_ciphertext, '') = '' or p_key_id !~ '^oyrk_[A-Za-z0-9_-]{8,64}$' or p_origin !~ '^https?://[^/?#@]+$' then raise exception 'bad_connection'; end if;
  insert into email_connections (workspace_id, email_origin, key_id, email_brand_name, email_list_name, created_by)
    values (p_workspace_id, p_origin, p_key_id, left(trim(p_brand), 120), left(trim(p_list), 120), p_actor) returning id into v_id;
  insert into email_connection_secrets (connection_id, ciphertext) values (v_id, p_ciphertext);
  perform replies_audit(p_actor, p_workspace_id, 'replies.connection_begin', v_id, jsonb_build_object('origin', p_origin, 'brand', p_brand, 'list', p_list));
  return v_id;
end $$;

create function replies_connection_confirm(p_actor uuid, p_workspace_id uuid, p_connection_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not replies_may(p_actor, p_workspace_id, 'connect') then raise exception 'not_allowed'; end if;
  update email_connections set status = 'active', confirmed_by = p_actor, confirmed_at = engine_now()
    where id = p_connection_id and workspace_id = p_workspace_id and status = 'pending';
  if not found then raise exception 'unknown_connection'; end if;
  perform replies_audit(p_actor, p_workspace_id, 'replies.connection_confirm', p_connection_id, null);
end $$;

-- Ending a connection pauses every offer on it and drops every reply not yet sent. Offers already shared keep their
-- page at Own Your Email (sign-up closed there too).
create function replies_connection_end(p_actor uuid, p_workspace_id uuid, p_connection_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not replies_may(p_actor, p_workspace_id, 'connect') then raise exception 'not_allowed'; end if;
  update email_connections set status = 'revoked', revoked_at = engine_now()
    where id = p_connection_id and workspace_id = p_workspace_id and status <> 'revoked';
  if not found then raise exception 'unknown_connection'; end if;
  delete from email_connection_secrets where connection_id = p_connection_id;
  update reply_campaigns set status = 'paused', updated_at = engine_now() where connection_id = p_connection_id and status in ('draft', 'active');
  update reply_dispatches d set status = 'skipped', reason = 'connection ended', finished_at = engine_now()
    from reply_campaigns c where c.id = d.campaign_id and c.connection_id = p_connection_id and d.status = 'queued';
  perform replies_audit(p_actor, p_workspace_id, 'replies.connection_end', p_connection_id, null);
end $$;

create function replies_connection_secret(p_connection_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', c.id, 'workspace_id', c.workspace_id, 'origin', c.email_origin, 'key_id', c.key_id, 'status', c.status, 'ciphertext', s.ciphertext)
  from email_connections c join email_connection_secrets s on s.connection_id = c.id where c.id = p_connection_id and c.status <> 'revoked'
$$;

-- ---------- Offers ----------
-- Saves the offer for one Instagram destination of a post in this business. Any change to the words, link, keyword,
-- reply, expiry or cap makes a new revision: a new link from Own Your Email, and any approval is gone.
create function replies_campaign_save(p_actor uuid, p_workspace_id uuid, p_target_id uuid, p_mode text, p_offer jsonb,
  p_keyword text, p_reply_text text, p_expires_at timestamptz, p_volume_cap integer) returns reply_campaigns
language plpgsql security definer set search_path = public as $$
declare
  v_conn email_connections;
  v_old reply_campaigns;
  v_new reply_campaigns;
  v_platform platform;
  v_changed boolean;
begin
  if not replies_may(p_actor, p_workspace_id, 'draft') then raise exception 'not_allowed'; end if;
  select a.platform into v_platform from post_targets t join posts p on p.id = t.post_id join social_accounts a on a.id = t.account_id
    where t.id = p_target_id and p.workspace_id = p_workspace_id and a.workspace_id = p_workspace_id and a.removed_at is null;
  if not found then raise exception 'unknown_target'; end if;
  if v_platform <> 'instagram' then raise exception 'not_instagram'; end if;
  select * into v_conn from email_connections where workspace_id = p_workspace_id and status = 'active';
  if not found then raise exception 'not_connected'; end if;
  if p_mode not in ('link', 'native') then raise exception 'bad_mode'; end if;
  if coalesce(trim(p_offer->>'title'), '') = '' or length(p_offer->>'title') > 120 or length(coalesce(p_offer->>'body', '')) > 4000
    or (coalesce(p_offer->>'resource_url', '') <> '' and (p_offer->>'resource_url') !~ '^https://[^/?#@\s]+') then raise exception 'bad_offer'; end if;
  if p_mode = 'native' and (coalesce(p_keyword, '') !~ '^[A-Za-z0-9]{2,30}$' or coalesce(p_reply_text, '') = ''
    or length(p_reply_text) > 900 or position('{offer_link}' in p_reply_text) = 0 or p_expires_at is null or p_volume_cap is null) then raise exception 'bad_native'; end if;

  select * into v_old from reply_campaigns where target_id = p_target_id and status <> 'archived' for update;
  if found then
    if v_old.mode <> p_mode then raise exception 'other_mode'; end if;
    v_changed := v_old.offer is distinct from p_offer or v_old.keyword is distinct from upper(p_keyword) or v_old.reply_text is distinct from p_reply_text
      or v_old.expires_at is distinct from p_expires_at or v_old.volume_cap is distinct from p_volume_cap or v_old.connection_id <> v_conn.id;
    if not v_changed then return v_old; end if;
    update reply_campaigns set offer = p_offer, keyword = case when p_mode = 'native' then upper(p_keyword) end,
      reply_text = case when p_mode = 'native' then p_reply_text end, expires_at = case when p_mode = 'native' then p_expires_at end,
      volume_cap = case when p_mode = 'native' then p_volume_cap end, connection_id = v_conn.id,
      revision = revision + 1, status = 'draft', approved_by = null, approved_at = null, approved_revision = null, approved_digest = null,
      updated_at = engine_now()
      where id = v_old.id returning * into v_new;
    -- Replies waiting for the old words are dropped: the new words need their own approval.
    update reply_dispatches set status = 'skipped', reason = 'the reply was changed', finished_at = engine_now() where campaign_id = v_old.id and status = 'queued';
  else
    insert into reply_campaigns (workspace_id, target_id, connection_id, mode, offer, keyword, reply_text, expires_at, volume_cap, created_by)
      values (p_workspace_id, p_target_id, v_conn.id, p_mode, p_offer, case when p_mode = 'native' then upper(p_keyword) end,
        case when p_mode = 'native' then p_reply_text end, case when p_mode = 'native' then p_expires_at end, case when p_mode = 'native' then p_volume_cap end, p_actor)
      returning * into v_new;
  end if;
  perform replies_audit(p_actor, p_workspace_id, 'replies.save', v_new.id, jsonb_build_object('mode', p_mode, 'revision', v_new.revision));
  return v_new;
end $$;

-- Records what Own Your Email made for one revision. A link mode offer is live from here; a native one waits for approval.
create function replies_campaign_provisioned(p_campaign_id uuid, p_revision integer, p_ref text, p_url text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update reply_campaigns set email_ref = p_ref, offer_url = p_url, provisioned_revision = p_revision,
    status = case when mode = 'link' and status = 'draft' then 'active' else status end, updated_at = engine_now()
    where id = p_campaign_id and revision = p_revision and status <> 'archived';
  return found;
end $$;

create function replies_campaign_set_status(p_actor uuid, p_workspace_id uuid, p_campaign_id uuid, p_status text) returns reply_campaigns
language plpgsql security definer set search_path = public as $$
declare c reply_campaigns;
begin
  if not replies_may(p_actor, p_workspace_id, 'draft') then raise exception 'not_allowed'; end if;
  select * into c from reply_campaigns where id = p_campaign_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_campaign'; end if;
  if c.status = 'archived' then raise exception 'archived'; end if;
  if p_status = 'active' then
    if c.provisioned_revision is distinct from c.revision then raise exception 'not_provisioned'; end if;
    if c.mode = 'native' and c.approved_revision is distinct from c.revision then raise exception 'not_approved'; end if;
    if not exists (select 1 from email_connections where id = c.connection_id and status = 'active') then raise exception 'not_connected'; end if;
  elsif p_status not in ('paused', 'archived') then raise exception 'bad_status';
  end if;
  update reply_campaigns set status = p_status, updated_at = engine_now() where id = c.id returning * into c;
  if p_status <> 'active' then
    update reply_dispatches set status = 'skipped', reason = 'the offer was ' || p_status, finished_at = engine_now() where campaign_id = c.id and status = 'queued';
  end if;
  perform replies_audit(p_actor, p_workspace_id, 'replies.' || p_status, c.id, null);
  return c;
end $$;

-- What a person approves for a native reply, as one hash: the destination, the account, the keyword, the exact words
-- with the real link in them, the expiry, the cap and the revision. Shown on the approval screen and checked again
-- right before every send.
create function replies_native_digest(c reply_campaigns) returns text
language sql stable security definer set search_path = public as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'target', c.target_id, 'account', (select a.platform_account_id from post_targets t join social_accounts a on a.id = t.account_id where t.id = c.target_id),
    'keyword', c.keyword, 'message', replace(c.reply_text, '{offer_link}', coalesce(c.offer_url, '')), 'link', c.offer_url,
    'expires_at', c.expires_at, 'cap', c.volume_cap, 'revision', c.revision)::text, 'UTF8')), 'hex')
$$;

create function replies_native_digest_of(p_actor uuid, p_workspace_id uuid, p_campaign_id uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare c reply_campaigns;
begin
  if not replies_may(p_actor, p_workspace_id, 'draft') and not replies_may(p_actor, p_workspace_id, 'approve') then raise exception 'not_allowed'; end if;
  select * into c from reply_campaigns where id = p_campaign_id and workspace_id = p_workspace_id;
  if not found or c.mode <> 'native' or c.offer_url is null then return null; end if;
  return replies_native_digest(c);
end $$;

-- A person with approval rights approves the exact reply (digest of post, account, keyword, words, link, expiry, cap).
create function replies_campaign_approve(p_actor uuid, p_workspace_id uuid, p_campaign_id uuid, p_revision integer, p_digest text) returns reply_campaigns
language plpgsql security definer set search_path = public as $$
declare c reply_campaigns;
begin
  if not replies_may(p_actor, p_workspace_id, 'approve') then raise exception 'not_allowed'; end if;
  select * into c from reply_campaigns where id = p_campaign_id and workspace_id = p_workspace_id for update;
  if not found then raise exception 'unknown_campaign'; end if;
  if c.mode <> 'native' then raise exception 'not_native'; end if;
  if c.revision <> p_revision or c.provisioned_revision is distinct from c.revision then raise exception 'changed'; end if;
  if c.status = 'archived' then raise exception 'archived'; end if;
  if coalesce(p_digest, '') <> replies_native_digest(c) then raise exception 'changed'; end if;
  if not exists (select 1 from email_connections where id = c.connection_id and status = 'active') then raise exception 'not_connected'; end if;
  update reply_campaigns set approved_by = p_actor, approved_at = engine_now(), approved_revision = revision, approved_digest = p_digest,
    status = 'active', updated_at = engine_now() where id = c.id returning * into c;
  perform replies_audit(p_actor, p_workspace_id, 'replies.approve', c.id, jsonb_build_object('revision', c.revision, 'digest', p_digest));
  return c;
end $$;

create function replies_campaign_summary_save(p_campaign_id uuid, p_summary jsonb, p_as_of timestamptz, p_error text) returns void
language sql security definer set search_path = public as $$
  update reply_campaigns set
    summary = coalesce(p_summary, summary), summary_as_of = case when p_summary is null then summary_as_of else p_as_of end,
    summary_checked_at = engine_now(), summary_error = p_error
  where id = p_campaign_id
$$;

-- ---------- Native: comments ----------
-- Stored before the webhook is answered. A retried or repeated delivery is stored once.
create function replies_comment_receive(p_account text, p_comment text, p_media text, p_actor_hash text, p_parent text, p_word text,
  p_from_owner boolean, p_created timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_account !~ '^[0-9]{1,30}$' or p_comment !~ '^[0-9_]{1,40}$' or p_media !~ '^[0-9_]{1,40}$' or coalesce(p_actor_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'bad_event';
  end if;
  insert into reply_comment_events (provider_account_id, comment_id, media_id, actor_hash, parent_id, word, from_owner, created_time)
    values (p_account, p_comment, p_media, p_actor_hash, nullif(p_parent, ''), left(upper(p_word), 64), coalesce(p_from_owner, false), p_created)
    on conflict (provider_account_id, comment_id) do nothing;
  return found;
end $$;

-- When the comment was made, read from Instagram by the worker (the webhook does not carry it). Without it the
-- comment is skipped: the seven-day reply window cannot be proved.
create function replies_comment_time(p_id bigint, p_created timestamptz) returns void
language sql security definer set search_path = public as $$
  update reply_comment_events set
    created_time = p_created,
    status = case when p_created is null then 'ignored' else status end,
    reason = case when p_created is null then 'could not read when the comment was made' else reason end
  where id = p_id and created_time is null and status in ('received', 'quarantined')
$$;

create function replies_untimed(p_limit integer) returns table (id bigint, provider_account_id text, comment_id text)
language sql stable security definer set search_path = public as $$
  select e.id, e.provider_account_id, e.comment_id from reply_comment_events e
  where e.created_time is null and e.status in ('received', 'quarantined') order by e.id limit p_limit
$$;

-- Matches stored comments to approved native offers. Every rule is checked here, where the data is, so a comment that
-- cannot be proved to belong to one approved offer on one published post never becomes a reply.
-- A comment on a post whose final Instagram id is not known yet waits (quarantine) for at most p_quarantine.
create function replies_match(p_limit integer, p_quarantine interval, p_window interval, p_margin interval) returns integer
language plpgsql security definer set search_path = public as $$
declare
  e reply_comment_events;
  v_accounts integer;
  v_acct social_accounts;
  v_target post_targets;
  c reply_campaigns;
  v_reason text;
  v_n integer := 0;
  v_now timestamptz := engine_now();
begin
  for e in select * from reply_comment_events where status in ('received', 'quarantined') and created_time is not null order by id limit p_limit for update skip locked loop
    v_reason := null;
    select count(*) into v_accounts from social_accounts where platform = 'instagram' and platform_account_id = e.provider_account_id and removed_at is null;
    if v_accounts = 0 then v_reason := 'no business here uses that Instagram account';
    elsif v_accounts > 1 then v_reason := 'more than one business uses that Instagram account';
    end if;
    if v_reason is null then
      select * into v_acct from social_accounts where platform = 'instagram' and platform_account_id = e.provider_account_id and removed_at is null;
      if v_acct.status <> 'active' then v_reason := 'the Instagram account needs to be connected again';
      elsif e.from_owner then v_reason := 'the account''s own comment';
      elsif e.parent_id is not null then v_reason := 'a reply to a comment, not a comment on the post';
      elsif e.word is null then v_reason := 'not the keyword';
      elsif e.created_time < v_now - p_window + p_margin then v_reason := 'too old for a private reply';
      end if;
    end if;
    if v_reason is null then
      select t.* into v_target from post_targets t where t.account_id = v_acct.id and t.platform_post_id = e.media_id and t.status = 'published';
      if not found then
        -- Is a native offer on this account still waiting for its post's final id? Then wait, briefly.
        if exists (select 1 from reply_campaigns rc join post_targets t on t.id = rc.target_id
            where t.account_id = v_acct.id and rc.mode = 'native' and rc.status = 'active'
              and (t.status in ('publishing', 'outcome_unknown', 'platform_processing')
                or (t.status = 'published' and (t.platform_post_id is null or t.platform_post_id like 'container:%'))))
          and e.received_at > v_now - p_quarantine then
          update reply_comment_events set status = 'quarantined', reason = 'waiting for the Instagram post id' where id = e.id;
          continue;
        end if;
        v_reason := 'not a post with an offer';
      end if;
    end if;
    if v_reason is null then
      select * into c from reply_campaigns where target_id = v_target.id and status <> 'archived';
      if not found or c.mode <> 'native' then v_reason := 'not a post with an automatic reply';
      elsif c.status = 'draft' then v_reason := 'the reply is not approved';
      elsif c.status <> 'active' then v_reason := 'the offer is ' || c.status;
      elsif c.approved_revision is distinct from c.revision or c.provisioned_revision is distinct from c.revision then v_reason := 'the reply is not approved';
      elsif c.expires_at <= v_now then v_reason := 'the offer has expired';
      elsif e.word <> c.keyword then v_reason := 'not the keyword';
      elsif e.created_time < c.approved_at then v_reason := 'made before the reply was switched on';
      elsif not exists (select 1 from email_connections where id = c.connection_id and status = 'active') then v_reason := 'the Own Your Email connection ended';
      elsif (select count(*) from reply_dispatches where campaign_id = c.id) >= c.volume_cap then v_reason := 'the offer reached its reply limit';
      end if;
    end if;
    if v_reason is null then
      begin
        insert into reply_dispatches (campaign_id, workspace_id, target_id, revision, event_id, provider_account_id, comment_id, actor_hash, comment_created_at, message_text, next_attempt_at)
          values (c.id, c.workspace_id, c.target_id, c.revision, e.id, e.provider_account_id, e.comment_id, e.actor_hash, e.created_time,
            replace(c.reply_text, '{offer_link}', c.offer_url), v_now);
        update reply_comment_events set status = 'matched', reason = null where id = e.id;
        update reply_campaigns set native_matched = native_matched + 1 where id = c.id;
        v_n := v_n + 1;
      exception when unique_violation then
        update reply_comment_events set status = 'ignored', reason = 'this person or comment already got a reply' where id = e.id;
      end;
    else
      update reply_comment_events set status = 'ignored', reason = v_reason where id = e.id;
    end if;
  end loop;
  return v_n;
end $$;

-- Hands out replies to send, within the account's rolling hourly budget, shared by every worker. Everything is checked
-- again right before the call; anything no longer allowed is skipped, never sent.
create function replies_claim(p_owner text, p_lease interval, p_hourly integer, p_limit integer, p_window interval, p_margin interval)
returns setof reply_dispatches language plpgsql security definer set search_path = public as $$
declare
  d reply_dispatches;
  c reply_campaigns;
  v_used integer;
  v_now timestamptz := engine_now();
  v_reason text;
begin
  if coalesce((select value from engine_config where key = 'replies.native_off'), '') = 'on' then return; end if;
  for d in select * from reply_dispatches where status = 'queued' and next_attempt_at <= v_now order by id limit p_limit for update skip locked loop
    perform pg_advisory_xact_lock(hashtext('replies:' || d.provider_account_id));
    select * into c from reply_campaigns where id = d.campaign_id;
    v_reason := null;
    if c.status <> 'active' then v_reason := 'the offer is ' || c.status;
    elsif c.revision <> d.revision or c.approved_revision is distinct from c.revision or c.approved_digest is distinct from replies_native_digest(c) then v_reason := 'the reply was changed';
    elsif c.expires_at <= v_now then v_reason := 'the offer has expired';
    elsif d.comment_created_at < v_now - p_window + p_margin then v_reason := 'too old for a private reply';
    elsif not exists (select 1 from email_connections where id = c.connection_id and status = 'active') then v_reason := 'the Own Your Email connection ended';
    elsif not exists (select 1 from post_targets t join social_accounts a on a.id = t.account_id
        where t.id = d.target_id and a.workspace_id = d.workspace_id and a.platform_account_id = d.provider_account_id and a.status = 'active' and a.removed_at is null
          and t.status = 'published') then v_reason := 'the post or account is no longer available';
    end if;
    if v_reason is not null then
      update reply_dispatches set status = 'skipped', reason = v_reason, finished_at = v_now where id = d.id;
      continue;
    end if;
    select count(*) into v_used from reply_dispatches where provider_account_id = d.provider_account_id and claimed_at > v_now - interval '1 hour';
    if v_used >= p_hourly then continue; end if;
    update reply_dispatches set status = 'in_flight', lease_owner = p_owner, lease_until = v_now + p_lease, claimed_at = v_now, attempts = attempts + 1
      where id = d.id returning * into d;
    return next d;
  end loop;
end $$;

-- What the transport said. retry is only for an answer Meta documents as safe to repeat; anything that might have
-- reached the person is 'unknown' and is never sent again automatically.
create function replies_finish(p_id bigint, p_owner text, p_outcome text, p_message_id text, p_reason text, p_retry_after interval) returns boolean
language plpgsql security definer set search_path = public as $$
declare d reply_dispatches;
begin
  select * into d from reply_dispatches where id = p_id and status = 'in_flight' and lease_owner = p_owner for update;
  if not found then return false; end if;
  if p_outcome = 'accepted' then
    update reply_dispatches set status = 'accepted', provider_message_id = left(p_message_id, 120), finished_at = engine_now(), lease_owner = null, lease_until = null where id = d.id;
    update reply_campaigns set native_accepted = native_accepted + 1 where id = d.campaign_id;
  elsif p_outcome = 'retry' and d.attempts < 3 then
    update reply_dispatches set status = 'queued', reason = left(p_reason, 200), lease_owner = null, lease_until = null,
      next_attempt_at = engine_now() + greatest(coalesce(p_retry_after, interval '0'), interval '30 seconds') where id = d.id;
  elsif p_outcome = 'unknown' then
    update reply_dispatches set status = 'unknown', reason = left(p_reason, 200), finished_at = engine_now(), lease_owner = null, lease_until = null where id = d.id;
    update reply_campaigns set native_unknown = native_unknown + 1 where id = d.campaign_id;
  else
    update reply_dispatches set status = 'rejected', reason = left(coalesce(p_reason, 'refused'), 200), finished_at = engine_now(), lease_owner = null, lease_until = null where id = d.id;
    update reply_campaigns set native_failed = native_failed + 1 where id = d.campaign_id;
  end if;
  return true;
end $$;

-- A worker that stopped mid-send leaves its reply in flight. It is never reset to send again: it becomes 'unknown'.
create function replies_expire_leases() returns integer
language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  with x as (
    update reply_dispatches set status = 'unknown', reason = 'the sender stopped before it heard back', finished_at = engine_now(), lease_owner = null
      where status = 'in_flight' and lease_until < engine_now() returning campaign_id),
  y as (update reply_campaigns c set native_unknown = native_unknown + z.n from (select campaign_id, count(*)::int n from x group by 1) z where c.id = z.campaign_id)
  select count(*) into v from x;
  return v;
end $$;

-- A redacted health view for one business: no comment, person or message content.
create function replies_health(p_actor uuid, p_workspace_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not replies_may(p_actor, p_workspace_id, 'draft') then raise exception 'not_allowed'; end if;
  return jsonb_build_object(
    'native_off', coalesce((select value from engine_config where key = 'replies.native_off'), '') = 'on',
    'queued', (select count(*) from reply_dispatches where workspace_id = p_workspace_id and status = 'queued'),
    'oldest_queued_at', (select min(created_at) from reply_dispatches where workspace_id = p_workspace_id and status = 'queued'),
    'last_event_at', (select max(e.received_at) from reply_comment_events e join social_accounts a on a.platform_account_id = e.provider_account_id and a.platform = 'instagram'
      where a.workspace_id = p_workspace_id),
    'sent_last_hour', (select count(*) from reply_dispatches where workspace_id = p_workspace_id and claimed_at > engine_now() - interval '1 hour'),
    'reasons', coalesce((select jsonb_object_agg(reason, n) from (select reason, count(*) n from reply_dispatches
      where workspace_id = p_workspace_id and status in ('skipped', 'rejected', 'unknown') and reason is not null group by reason) r), '{}'::jsonb));
end $$;

-- Comments are kept 30 days; replies 90 days (for support and duplicate checks within the reply window).
create function replies_prune() returns void
language sql security definer set search_path = public as $$
  delete from reply_comment_events e where e.received_at < engine_now() - interval '30 days'
    and not exists (select 1 from reply_dispatches d where d.event_id = e.id);
  with old as (delete from reply_dispatches where created_at < engine_now() - interval '90 days' and status not in ('queued', 'in_flight') returning event_id)
  delete from reply_comment_events where id in (select event_id from old);
$$;

-- Meta's uninstall and data deletion callbacks (lib/meta-removed.ts): once an Instagram account's saved sign-in is
-- deleted, its comment records and private-reply records go too, and its automatic replies stop.
create function replies_forget_account(p_account_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare v_ig text; v_n integer := 0; v_m integer;
begin
  select platform_account_id into v_ig from social_accounts where id = p_account_id and platform = 'instagram';
  if v_ig is null then return 0; end if;
  with gone as (delete from reply_dispatches where provider_account_id = v_ig returning event_id)
  select count(*) into v_n from gone;
  delete from reply_comment_events where provider_account_id = v_ig;
  get diagnostics v_m = row_count;
  update reply_campaigns c set status = 'paused', updated_at = engine_now()
    from post_targets t where t.id = c.target_id and t.account_id = p_account_id and c.mode = 'native' and c.status = 'active';
  return v_n + v_m;
end $$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'replies_may(uuid,uuid,text)', 'replies_audit(uuid,uuid,text,uuid,jsonb)',
    'replies_connection_begin(uuid,uuid,text,text,text,text,text)', 'replies_connection_confirm(uuid,uuid,uuid)', 'replies_connection_end(uuid,uuid,uuid)',
    'replies_connection_secret(uuid)', 'replies_campaign_save(uuid,uuid,uuid,text,jsonb,text,text,timestamptz,integer)',
    'replies_campaign_provisioned(uuid,integer,text,text)', 'replies_campaign_set_status(uuid,uuid,uuid,text)',
    'replies_campaign_approve(uuid,uuid,uuid,integer,text)', 'replies_campaign_summary_save(uuid,jsonb,timestamptz,text)',
    'replies_comment_receive(text,text,text,text,text,text,boolean,timestamptz)', 'replies_comment_time(bigint,timestamptz)', 'replies_untimed(integer)',
    'replies_native_digest(reply_campaigns)', 'replies_native_digest_of(uuid,uuid,uuid)', 'replies_match(integer,interval,interval,interval)',
    'replies_claim(text,interval,integer,integer,interval,interval)', 'replies_finish(bigint,text,text,text,text,interval)',
    'replies_expire_leases()', 'replies_health(uuid,uuid)', 'replies_prune()', 'replies_forget_account(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;
