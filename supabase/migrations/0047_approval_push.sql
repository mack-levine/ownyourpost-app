-- A phone alert when a post is waiting for approval (2026-12-10). Until now pushes went out only for
-- "time to post" and for problems; a post an editor, an agent or an API key sent for approval just sat there.
--
-- One open alert per post (dedupe 'approval:<post id>'), opened when any of its accounts goes to
-- pending_approval and resolved once none is waiting any more (approved, sent back or cancelled).
-- /api/notify sends it only to people who can approve that post. Errors are logged and swallowed: an alert
-- never stops a post. Apply this migration BEFORE deploying the app change; the old app ignores the new code.

create function approval_alert_on_target() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p posts;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return null; end if;
  begin
    if new.status is distinct from 'pending_approval' and (tg_op = 'INSERT' or old.status is distinct from 'pending_approval') then
      return null;   -- neither entering nor leaving approval
    end if;
    -- One change at a time per post: two accounts leaving at once would each still see the other as waiting,
    -- and one entering while the last leaves could have its alert closed. The check below then reads committed rows.
    perform pg_advisory_xact_lock(hashtext('approval:' || new.post_id));
    if new.status = 'pending_approval' then
      select * into p from posts where id = new.post_id;
      perform engine_open_alert(jsonb_build_object(
        -- No targetId: cancelling one account resolves its target's alerts, and this one covers the whole post.
        -- /api/notify reads the post id back out of the dedupe key.
        'workspaceId', p.workspace_id, 'dedupeKey', 'approval:' || p.id,
        'severity', 'amber', 'code', 'approval.needed',
        'message', 'A post is waiting for your approval.',
        'action', 'Open it to approve it or send it back.'));
    else
      if not exists (select 1 from post_targets t where t.post_id = new.post_id and t.status = 'pending_approval') then
        perform engine_resolve_alerts(jsonb_build_object('dedupeKey', 'approval:' || new.post_id));
      end if;
    end if;
  exception when others then
    raise warning 'approval_alert_on_target: %', sqlerrm;
  end;
  return null;
end $$;

revoke all on function approval_alert_on_target() from public, anon, authenticated;

create trigger post_targets_approval_alert after insert or update of status on post_targets
  for each row execute function approval_alert_on_target();

-- Only change from 0036: an unsent approval.needed alert also asks the app to push.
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
      and ((a.notified_at is null and (a.severity = 'red' or a.code in ('assisted.your_turn', 'approval.needed'))) or engine_reminder_due(a))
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
