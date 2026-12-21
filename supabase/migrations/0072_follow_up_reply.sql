-- Follow-up reply (2026-12-19). A post can carry one follow-up: words Own Your Post posts as a reply under the post
-- itself, a set time after the post goes out, on each account where it can (FOLLOW_UP_PLATFORMS below). Same words on
-- every account; words longer than a platform takes go out as a short chain of replies. Off unless a person turns it
-- on for that post, and nothing goes out at all until the master switch is on (engine_config follow_up.enabled =
-- 'on'; missing or anything else = off).
--
-- Only an owner or admin sets it: the words go out on their own, like a post scheduled without approval.
-- A reply is never sent twice: a send whose answer was lost is marked "unknown" and left for a person to look at.
-- Removing it: supabase/rollbacks/0072_follow_up_reply_down.sql (drops the tables and functions and puts
-- engine_sweep_needed back as it was before 0072).

create table post_follow_ups (
  post_id uuid primary key references posts(id) on delete cascade,
  workspace_id uuid not null references workspaces(id),
  body text not null check (length(btrim(body)) between 1 and 5000),
  delay_minutes integer not null default 0 check (delay_minutes between 0 and 1440),   -- at most 1 day (the longest choice on screen)
  enabled boolean not null default true,
  -- The delay counts from the later of the post going out and this time, so turning it on for a post that is
  -- already out never sends it at once without the delay.
  set_at timestamptz not null default now(),
  set_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);
create index post_follow_ups_by_workspace on post_follow_ups (workspace_id) where enabled;

-- One row per account the follow-up went to (or tried to). Written only by the publishing run.
create table follow_up_sends (
  target_id uuid primary key references post_targets(id) on delete cascade,
  post_id uuid not null references posts(id) on delete cascade,
  workspace_id uuid not null references workspaces(id),
  status text not null check (status in ('waiting', 'sending', 'sent', 'failed', 'unknown')),
  attempts integer not null default 0,
  first_due_at timestamptz not null,        -- fixed for the life of the row: part of the platform's idempotency key
  due_at timestamptz not null,
  lease_until timestamptz,
  reply_ids jsonb not null default '[]',    -- the reply posts that went out, in order
  permalink text,                           -- the first reply's address
  error text,                               -- why it did not go out, in plain words
  updated_at timestamptz not null default now()
);
create index follow_up_sends_by_post on follow_up_sends (post_id);

alter table post_follow_ups enable row level security;
alter table follow_up_sends enable row level security;
alter table post_follow_ups force row level security;
alter table follow_up_sends force row level security;
revoke all on post_follow_ups, follow_up_sends from anon, authenticated;
grant select on post_follow_ups, follow_up_sends to authenticated;
create policy member_read on post_follow_ups for select to authenticated using (is_member(workspace_id));
create policy member_read on follow_up_sends for select to authenticated using (is_member(workspace_id));

-- Platforms where Own Your Post can reply under its own post with the sign-in it already has. Threads needs
-- threads_manage_replies and Instagram a comments permission, which the app does not ask for yet.
create function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon']
$$;

-- The master switch. Off unless an operator sets engine_config follow_up.enabled to 'on'. While off nothing is due,
-- claimed or woken for; per-post settings are kept and saving still works.
create function follow_up_sending_on() returns boolean language sql stable set search_path = public as $$
  select coalesce((select value from engine_config where key = 'follow_up.enabled'), '') = 'on'
$$;
revoke all on function follow_up_sending_on() from public, anon, authenticated;

-- True when a send may have put something on the platform: sent, maybe sent, being sent, or failed partway.
create function follow_up_went_out(p_status text, p_reply_ids jsonb) returns boolean language sql immutable as $$
  select p_status in ('sending', 'sent', 'unknown') or (p_status = 'failed' and jsonb_array_length(coalesce(p_reply_ids, '[]')) > 0)
$$;

-- Turns the follow-up on or off, or changes it. Its words can't change once it went out anywhere.
create function set_follow_up(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_body text, p_delay_minutes integer, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_body text := btrim(coalesce(p_body, ''));
  v_old post_follow_ups;
  v_went_out boolean;
begin
  if v_role is null or v_role not in ('owner', 'admin') then raise exception 'not_allowed'; end if;
  if not exists (select 1 from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null) then
    raise exception 'unknown_post';
  end if;
  if p_delay_minutes is null or p_delay_minutes < 0 or p_delay_minutes > 1440 then raise exception 'bad_delay'; end if;
  select * into v_old from post_follow_ups where post_id = p_post_id for update;
  v_went_out := exists (select 1 from follow_up_sends where post_id = p_post_id and follow_up_went_out(status, reply_ids));
  if v_went_out then
    -- Gone out (or maybe out, or on its way) somewhere: it can still be turned off for the rest, but not reworded or re-timed.
    if p_enabled and (v_old.post_id is null or v_body <> v_old.body or p_delay_minutes <> v_old.delay_minutes) then
      raise exception 'already_sent';
    end if;
  end if;
  if p_enabled and (length(v_body) < 1 or length(v_body) > 5000) then raise exception 'bad_body'; end if;
  if v_old.post_id is null then
    if not p_enabled then return; end if;
    insert into post_follow_ups (post_id, workspace_id, body, delay_minutes, enabled, set_by)
      values (p_post_id, p_workspace_id, v_body, p_delay_minutes, true, p_actor);
  else
    -- Once it went out anywhere its words and delay stay as sent, even when it is only being turned off (a stale form
    -- must not rewrite what went out, and turning it back on must not bring other words).
    update post_follow_ups set
      body = case when not v_went_out and length(v_body) between 1 and 5000 then v_body else body end,
      delay_minutes = case when v_went_out then delay_minutes else p_delay_minutes end,
      enabled = p_enabled, set_by = p_actor, updated_at = now(),
      -- Saving it on restarts the delay from now (the card says the delay counts from Save), unless it already went
      -- out somewhere: then the rest keep the time the sent ones had.
      set_at = case when not v_went_out and p_enabled then now() else set_at end
      where post_id = p_post_id;
  end if;
  -- A waiting retry, or a refusal where nothing went out, sent nothing: drop it, so it is worked out again from the
  -- new words, time and delay (a reply refused as too long goes out once it is shortened).
  delete from follow_up_sends where post_id = p_post_id and not follow_up_went_out(status, reply_ids);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.follow_up', 'post', p_post_id,
      jsonb_build_object('enabled', p_enabled, 'delay_minutes', p_delay_minutes, 'body', v_body)
    from workspaces w where w.id = p_workspace_id;
end $$;
revoke all on function set_follow_up(uuid, uuid, uuid, text, integer, boolean) from public, anon, authenticated;
grant execute on function set_follow_up(uuid, uuid, uuid, text, integer, boolean) to service_role;

-- Accounts whose follow-up is due: the post is out (and read back or accepted, not marked by hand), the account
-- posts by itself on a platform that can reply, and no send has started for it.
create function follow_up_due_rows(p_now timestamptz) returns table (target_id uuid, post_id uuid, workspace_id uuid, due_at timestamptz)
language sql stable set search_path = public as $$
  select pt.id, pt.post_id, f.workspace_id, greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes)
  from post_targets pt
  join post_follow_ups f on f.post_id = pt.post_id and f.enabled
  join posts p on p.id = pt.post_id and p.deleted_at is null
  join social_accounts s on s.id = pt.account_id
  where pt.status = 'published' and pt.platform_post_id is not null and pt.published_at is not null
    and pt.removed_at is null and pt.by_hand_at is null
    and coalesce(pt.confirmation, '') in ('read_back', 'accepted_only')
    and s.status = 'active' and coalesce(s.publish_mode, 'auto') = 'auto' and s.platform::text = any (follow_up_platforms())
    -- never to a platform the business blocked ("Never post to")
    and not exists (select 1 from workspace_holds h where h.workspace_id = f.workspace_id and s.platform = any (h.blocked_platforms))
    and follow_up_sending_on()
    and greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes) <= p_now
    and not exists (select 1 from follow_up_sends fs where fs.target_id = pt.id)
$$;
revoke all on function follow_up_due_rows(timestamptz) from public, anon, authenticated;

-- Claims due follow-ups for one run: new ones, and waiting ones whose retry time came. A send whose lease ran out
-- (the run stopped mid-send) is marked unknown first and never sent again.
create function follow_up_claim(p_limit integer, p_lease_seconds integer)
returns table (target_id uuid, account_id uuid, platform text, parent_id text, root_id text, body text, attempts integer, first_due_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_now timestamptz := engine_now();
begin
  update follow_up_sends fs set status = 'unknown', lease_until = null, updated_at = v_now,
    error = 'The run stopped while sending this reply, so it may or may not have gone out. Own Your Post did not send it again. Look under the post.'
    where fs.status = 'sending' and fs.lease_until < v_now;

  insert into follow_up_sends (target_id, post_id, workspace_id, status, first_due_at, due_at)
    select d.target_id, d.post_id, d.workspace_id, 'waiting', d.due_at, d.due_at from follow_up_due_rows(v_now) d
    on conflict on constraint follow_up_sends_pkey do nothing;

  return query
  with picked as (
    select fs.target_id from follow_up_sends fs
    join post_follow_ups f on f.post_id = fs.post_id and f.enabled
    join post_targets pt on pt.id = fs.target_id and pt.status = 'published' and pt.removed_at is null
    join social_accounts s on s.id = pt.account_id and s.status = 'active'
    where fs.status = 'waiting' and fs.due_at <= v_now
      and follow_up_sending_on()
      and not exists (select 1 from workspace_holds h where h.workspace_id = fs.workspace_id and s.platform = any (h.blocked_platforms))
      -- Still due by the follow-up as saved now (a save may have changed the delay since this row was made).
      and greatest(pt.published_at, f.set_at) + make_interval(mins => f.delay_minutes) <= v_now
    order by fs.due_at
    limit greatest(p_limit, 0)
    -- The follow-up row is held (shared) until this claim commits, so a save can't change its words in between:
    -- a save that is under way is skipped (it is claimed next run, with the new words), and a save that comes after
    -- waits, then sees the send under way and refuses to reword it.
    for update of fs skip locked
    for share of f skip locked
  ), claimed as (
    update follow_up_sends fs set status = 'sending', attempts = fs.attempts + 1,
      lease_until = v_now + make_interval(secs => p_lease_seconds), updated_at = v_now
    from picked where fs.target_id = picked.target_id
    returning fs.target_id, fs.post_id, fs.attempts, fs.first_due_at
  )
  select c.target_id, pt.account_id, s.platform::text, coalesce(pt.overrides #>> '{threadPosted,-1,id}', pt.platform_post_id),
    coalesce(pt.overrides #>> '{threadPosted,0,id}', pt.platform_post_id), f.body, c.attempts, c.first_due_at
  from claimed c
  join post_targets pt on pt.id = c.target_id
  join social_accounts s on s.id = pt.account_id
  join post_follow_ups f on f.post_id = c.post_id;
end $$;
revoke all on function follow_up_claim(integer, integer) from public, anon, authenticated;
grant execute on function follow_up_claim(integer, integer) to service_role;

-- Records how a claimed send ended. p_status: sent, failed, unknown, or waiting (try again at p_retry_at).
-- p_not_tried: the claim never reached the platform (our own posting-limit wait), so it doesn't count as a try.
create function follow_up_finish(p_target_id uuid, p_status text, p_reply_ids jsonb, p_permalink text, p_error text, p_retry_at timestamptz, p_not_tried boolean default false)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_ok boolean;
begin
  if p_status not in ('sent', 'failed', 'unknown', 'waiting') then raise exception 'bad_status'; end if;
  update follow_up_sends set status = p_status, lease_until = null, updated_at = engine_now(),
    reply_ids = coalesce(p_reply_ids, '[]'), permalink = p_permalink, error = left(p_error, 500),
    attempts = case when p_status = 'waiting' and p_not_tried then greatest(attempts - 1, 0) else attempts end,
    due_at = case when p_status = 'waiting' then coalesce(p_retry_at, engine_now() + interval '5 minutes') else due_at end
    where target_id = p_target_id and status = 'sending'
    returning true into v_ok;
  return coalesce(v_ok, false);
end $$;
revoke all on function follow_up_finish(uuid, text, jsonb, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function follow_up_finish(uuid, text, jsonb, text, text, timestamptz, boolean) to service_role;

-- The every-minute wake also calls the publishing run when a follow-up is due (or a send's lease ran out).
create or replace function engine_sweep_needed() returns boolean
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
  ) or exists (
    select 1 from follow_up_due_rows(engine_now())
  ) or exists (
    select 1 from follow_up_sends where status = 'sending' and lease_until < engine_now()
  ) or exists (
    -- a retry that is due, while the follow-up is still on and the post still up
    select 1 from follow_up_sends fs
    join post_follow_ups f on f.post_id = fs.post_id and f.enabled
    join post_targets pt on pt.id = fs.target_id and pt.status = 'published' and pt.removed_at is null
    join social_accounts s on s.id = pt.account_id and s.status = 'active'
    where fs.status = 'waiting' and fs.due_at <= engine_now()
      and follow_up_sending_on()
      and not exists (select 1 from workspace_holds h where h.workspace_id = fs.workspace_id and s.platform = any (h.blocked_platforms))
  )
$$;
revoke all on function engine_sweep_needed() from public, anon, authenticated;
