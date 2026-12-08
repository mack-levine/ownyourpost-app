-- Post-time reminders without a worker, and phone/computer alerts (2026-10-31).
-- Hand-posted accounts need nothing from Trigger.dev: at post time the database hands the post to the owner
-- itself, through the same compare-and-set functions the engine uses. The engine's own sweeper does the
-- same thing once it runs; whichever goes first wins and the other finds nothing to do.

-- Service-only settings the scheduler needs, e.g. app_url (where to ask for alerts to be sent).
create table engine_config (key text primary key, value text not null);
alter table engine_config enable row level security;
alter table engine_config force row level security;   -- no policy: service role only, like rate_buckets

-- Browser push subscriptions (Web Push; free, no third-party account). One row per browser per person.
create table push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table push_subscriptions enable row level security;
alter table push_subscriptions force row level security;
create policy own_read on push_subscriptions for select to authenticated using (user_id = auth.uid());

create function platform_label(p platform) returns text
language sql immutable set search_path = public as $$
  select case p when 'instagram' then 'Instagram' when 'facebook_page' then 'Facebook Page' when 'threads' then 'Threads'
    when 'tiktok' then 'TikTok' when 'youtube' then 'YouTube' when 'pinterest' then 'Pinterest' when 'linkedin' then 'LinkedIn'
    when 'x' then 'X' when 'bluesky' then 'Bluesky' when 'google_business' then 'Google Business Profile' end
$$;

-- Same wording as yourTurnAlert() in packages/engine/src/alerts.ts.
create function engine_hand_due_to_owner() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n int := 0;
begin
  for r in
    select pt.id, pt.attempt_generation as gen, s.id as account_id, platform_label(s.platform) as label,
           coalesce(s.handle, s.platform_account_id) as handle, w.id as workspace_id, w.name as ws
    from post_targets pt
      join posts p on p.id = pt.post_id
      join social_accounts s on s.id = pt.account_id
      join workspaces w on w.id = p.workspace_id
    where pt.status = 'scheduled' and s.publish_mode = 'assisted' and s.status = 'active' and s.removed_at is null
      and coalesce(pt.due_at, p.scheduled_at) <= engine_now()
    order by coalesce(pt.due_at, p.scheduled_at)
    limit 200
  loop
    if engine_update_target(r.id, jsonb_build_object('status', 'scheduled', 'generation', r.gen), 'awaiting_owner',
         jsonb_build_object('leaseUntil', null, 'claimToken', null, 'alertedAt', null),
         'the owner posts this one by hand', 'system', null) is null then
      continue;   -- the engine or another run got there first
    end if;
    perform engine_open_alert(jsonb_build_object(
      'workspaceId', r.workspace_id, 'accountId', r.account_id, 'targetId', r.id, 'dedupeKey', 'turn:' || r.id,
      'severity', 'amber', 'code', 'assisted.your_turn',
      'message', format('Time to post on %s''s %s account @%s. The caption is ready to copy.', r.ws, r.label, r.handle),
      'action', format('Open %s, post it, then press Mark as posted.', r.label)));
    perform engine_update_target(r.id, jsonb_build_object('status', 'awaiting_owner', 'generation', r.gen), null,
      jsonb_build_object('alertedAt', engine_now_ms()), 'owner reminded', 'system', null);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Every minute (pg_cron, from 0008): hand due posts to their owners, ask the app to push any unsent
-- alerts, then start the Trigger.dev sweeper if it has work and a key.
create or replace function engine_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text;
  v_app text;
begin
  perform engine_hand_due_to_owner();

  select value into v_app from engine_config where key = 'app_url';
  if v_app is not null and exists (
    select 1 from alerts where resolved_at is null and notified_at is null and (severity = 'red' or code = 'assisted.your_turn')
  ) then
    perform net.http_post(url := v_app || '/api/notify', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json'));
  end if;

  if not engine_sweep_needed() then return; end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'trigger_secret_key';
  if v_key is null then return; end if;
  perform net.http_post(
    url := 'https://api.trigger.dev/api/v1/tasks/publish-sweeper/trigger',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json'),
    body := jsonb_build_object('payload', '{}'::jsonb,
      'options', jsonb_build_object('idempotencyKey', 'sweep-' || to_char(engine_now(), 'YYYYMMDDHH24MI')))
  );
end $$;

revoke all on function engine_hand_due_to_owner() from public, anon, authenticated;
