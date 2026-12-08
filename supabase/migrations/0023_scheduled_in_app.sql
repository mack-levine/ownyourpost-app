-- A post that was scheduled inside the platform's own app (Instagram, TikTok Studio, YouTube Studio...)
-- stops being SentStamp's job: its account is cancelled here so no reminder goes out. Until now that
-- also hid it from the calendar, so the owner could not see what was planned. scheduled_in_app names
-- the app that will post it; the calendar shows such accounts in their own style instead of hiding them.
alter table post_targets add column if not exists scheduled_in_app text
  check (scheduled_in_app is null or length(trim(scheduled_in_app)) between 1 and 60);

-- Accounts already handed to an app's own scheduler (2026-11-12) said so in their cancel reason.
update post_targets t
   set scheduled_in_app = substring(s.reason from 'replaced by a copy in (.+?)''s? own scheduler')
  from state_transitions s
 where s.target_id = t.id
   and t.status = 'cancelled'
   and t.scheduled_in_app is null
   and s.to_status = 'cancelled'
   and s.reason ~ 'replaced by a copy in .+ own scheduler';

-- Hand one account of a post to the platform's own scheduler: no reminder, still on the calendar.
create or replace function mark_scheduled_in_app(p_actor uuid, p_target uuid, p_app text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_ws uuid;
  v_role member_role;
begin
  if coalesce(trim(p_app), '') = '' or length(trim(p_app)) > 60 then raise exception 'bad_app'; end if;
  select p.workspace_id into v_ws from post_targets t join posts p on p.id = t.post_id where t.id = p_target;
  if v_ws is null then raise exception 'unknown_target'; end if;
  v_role := actor_role(p_actor, v_ws);
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if not move_target(p_target, 'cancelled', '{}'::jsonb,
                     format('replaced by a copy in %s''s own scheduler; it posts by itself, no reminder needed', trim(p_app)), p_actor) then
    return false;
  end if;
  update post_targets set scheduled_in_app = trim(p_app) where id = p_target;
  return true;
end $$;

revoke all on function mark_scheduled_in_app(uuid, uuid, text) from public, anon, authenticated;
grant execute on function mark_scheduled_in_app(uuid, uuid, text) to service_role;
