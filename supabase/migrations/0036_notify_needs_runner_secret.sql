-- /api/notify used to be open to anyone, because it only sends alerts that are already due. It still reads
-- every workspace's alerts and memberships with the admin client, so from now on only the database's own
-- scheduler may call it: engine_wake() sends the runner secret on /api/notify too, the same way it already
-- does for /api/publish, and the route checks it with engine_runner_secret_ok().
--
-- Apply this migration BEFORE deploying the app change. With the migration first, the old app simply ignores
-- the extra header; with the app first, every notify call is refused until the migration lands.
-- Only change from 0013: v_secret is read up front and sent on the /api/notify call.

create or replace function engine_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_key text;
  v_app text;
  v_secret text;
begin
  perform engine_hand_due_to_owner();

  select value into v_app from engine_config where key = 'app_url';
  select value into v_secret from engine_config where key = 'runner_secret';
  if v_app is not null and exists (
    select 1 from alerts a where a.resolved_at is null
      and ((a.notified_at is null and (a.severity = 'red' or a.code = 'assisted.your_turn')) or engine_reminder_due(a))
  ) then
    perform net.http_post(url := v_app || '/api/notify', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-sentstamp-runner', v_secret));
  end if;

  if not engine_sweep_needed() then return; end if;
  if v_app is not null then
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

revoke all on function engine_wake() from public, anon, authenticated;
