-- "Post it yourself" on any account (2026-12-14). One tap opens the platform with the words ready; this
-- function makes the account's post "your turn" first, so nothing else sends it. On an account Own Your Post
-- posts to by itself, that is what stops the automatic send. The web app calls it with the service role and
-- passes the signed-in user as p_actor, like the functions in 0012.
--
-- No double post: the row is locked and every step is a compare-and-set on its status and attempt
-- generation. If the publishing job claimed it first (scheduled -> publishing), this refuses with
-- post_in_flight. If this goes first, the job's claim finds the account's post no longer scheduled and stops.
-- The generation is bumped, so any job already queued for the old one is stale.
--
-- A post waiting for approval can't be handed off, and a draft only by someone who may schedule without
-- approval. Moving the post to a new time later puts it back on the schedule, as for any "your turn" post.
create function hand_off_target(p_actor uuid, p_workspace_id uuid, p_target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  cur post_targets;
  v_post posts;
  v_now timestamptz := engine_now();
  v_steps target_status[];
  v_last target_status;
  v_status target_status;
  s target_status;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select pt.* into cur from post_targets pt join posts p on p.id = pt.post_id
    where pt.id = p_target and p.workspace_id = p_workspace_id and p.deleted_at is null
    for update of pt;
  if not found then raise exception 'unknown_target'; end if;
  if cur.status = 'awaiting_owner' then return; end if;   -- already the owner's turn
  if cur.status = 'pending_approval' or (cur.status = 'draft' and not schedules_directly(v_role, p_workspace_id)) then
    raise exception 'needs_approval';
  end if;
  if cur.scheduled_in_app is not null then raise exception 'scheduled_in_app'; end if;
  v_steps := case cur.status
    when 'scheduled' then array['awaiting_owner']
    when 'draft' then array['scheduled', 'awaiting_owner']
    when 'approved' then array['scheduled', 'awaiting_owner']
    when 'at_risk' then array['scheduled', 'awaiting_owner'] end::target_status[];
  if v_steps is null then
    raise exception '%', case cur.status when 'published' then 'already_posted' when 'cancelled' then 'post_cancelled' else 'post_in_flight' end;
  end if;

  select * into v_post from posts where id = cur.post_id;
  -- Same rule as 0040: words with a "[Fill in: ...]" blank never go out.
  if coalesce(cur.overrides ->> 'caption', v_post.base_caption) ~* '\[\s*fill in\s*:' then raise exception 'has_blanks'; end if;
  v_last := v_steps[cardinality(v_steps)];
  v_status := cur.status;
  foreach s in array v_steps loop
    if engine_update_target(p_target, jsonb_build_object('status', v_status, 'generation', cur.attempt_generation), s,
         case when s = v_last
           then jsonb_build_object('dueAt', engine_ms(coalesce(cur.due_at, v_post.scheduled_at, v_now)),
             'generation', cur.attempt_generation + 1, 'leaseUntil', null, 'claimToken', null, 'jobDueAt', null,
             'preflightAt', null, 'lastError', null, 'alertedAt', engine_ms(v_now))
           else '{}'::jsonb end,
         'the owner chose to post it by hand', 'user', p_actor) is null then
      raise exception 'post_changed';
    end if;
    v_status := s;
  end loop;
  perform engine_resolve_alerts(jsonb_build_object('targetId', p_target));
  -- A draft had no time; posting it now gives it one, so it shows on the calendar.
  update posts set scheduled_at = v_now, updated_at = v_now where id = cur.post_id and scheduled_at is null;
end $$;

revoke all on function hand_off_target(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function hand_off_target(uuid, uuid, uuid) to service_role;
