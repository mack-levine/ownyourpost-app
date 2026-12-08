-- Migration 0020 (2026-11-12): a post that "needs a look" can be edited.
--
-- Found by clicking through the live site. When the pre-flight check finds a problem the post moves to
-- "needs a look" (at_risk) and tells its owner "Edit the post to fix it". But update_post and revise_post
-- refused any post with an at_risk row ('post_in_flight'), so the owner had no way to fix it: only cancel,
-- delete, or start again as a new post.
--
-- The engine's state rules already allow at_risk -> scheduled, draft and cancelled, so nothing there
-- changes. Now:
--   * update_post and revise_post accept a post with at_risk rows;
--   * saving such a post moves each at_risk row to scheduled (or drafts, or approval) with its error
--     cleared and its pre-flight reset, so the engine checks the corrected post again;
--   * a fix saved after the post's time has passed keeps that time, and the post then goes out, or is
--     handed to its owner, straight away, the same as when the engine's own re-check passes;
--   * leaving at_risk closes its alert, as leaving "your turn" already did.
--
-- Done as text replacements of the stored definitions so the rest of each function stays as written.
do $do$
declare
  d text;
  procedure_name text;

  gate_a constant text := 'and status not in (''draft'', ''pending_approval'', ''approved'', ''scheduled'', ''awaiting_owner'', ''cancelled'')) then';
  gate_b constant text := 'and status not in (''draft'', ''pending_approval'', ''approved'', ''scheduled'', ''awaiting_owner'', ''at_risk'', ''cancelled'')) then';
  past_a constant text := 'status not in (''scheduled'', ''awaiting_owner'', ''cancelled''))) then';
  past_b constant text := 'status not in (''scheduled'', ''awaiting_owner'', ''at_risk'', ''cancelled''))) then';
  move_a constant text := 'if not move_target(t.id, v_to, v_patch,';
  move_b constant text := 'if t.status = ''at_risk'' then v_patch := v_patch || jsonb_build_object(''lastError'', null); end if;
    if not move_target(t.id, v_to, v_patch,';
  alert_a constant text := 'if cur.status = ''awaiting_owner'' and p_to <> ''awaiting_owner'' then';
  alert_b constant text := 'if cur.status in (''awaiting_owner'', ''at_risk'') and p_to <> cur.status then';
begin
  -- update_post: the gate, the past-time allowance, and the cleared error.
  procedure_name := 'public.update_post(uuid,uuid,uuid,text,timestamptz)';
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, gate_a, ''))) / length(gate_a) <> 1
     or (length(d) - length(replace(d, past_a, ''))) / length(past_a) <> 1
     or (length(d) - length(replace(d, move_a, ''))) / length(move_a) <> 1 then
    raise exception '% is not as migration 0012 left it', procedure_name;
  end if;
  execute replace(replace(replace(d, gate_a, gate_b), past_a, past_b), move_a, move_b);

  -- revise_post: the gate.
  procedure_name := 'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)';
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, gate_a, ''))) / length(gate_a) <> 1 then
    raise exception '% is not as migration 0017 left it', procedure_name;
  end if;
  execute replace(d, gate_a, gate_b);

  -- move_target: leaving "needs a look" closes its alert.
  procedure_name := 'public.move_target(uuid,target_status,jsonb,text,uuid)';
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, alert_a, ''))) / length(alert_a) <> 1 then
    raise exception '% is not as migration 0012 left it', procedure_name;
  end if;
  execute replace(d, alert_a, alert_b);
end $do$;
