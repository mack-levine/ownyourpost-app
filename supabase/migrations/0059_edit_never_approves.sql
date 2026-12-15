-- Editing a post never approves it (the owner, 2026-12-14). Before this, when someone who schedules directly saved
-- or moved a post that was waiting for approval, update_post put every account on the schedule: the edit
-- button read "Save and approve", and a calendar drag (reschedule_post) did the same with no label at all.
-- Now an account waiting for approval keeps waiting, at its new time and words; decide_post (Approve) is the
-- only yes. Drafts, scheduled posts and the rest move exactly as before.
-- Done as text replacements of the stored definition, like 0020, so the rest of update_post stays as written.
do $do$
declare
  procedure_name constant text := 'public.update_post(uuid,uuid,uuid,text,timestamptz)';
  d text;
  decl_a constant text := '  v_patch jsonb;';
  decl_b constant text := '  v_patch jsonb;
  v_dest target_status;';
  dest_a constant text := '    v_patch := case when v_same_time and t.status = v_to then';
  dest_b constant text := '    v_dest := case when v_to = ''scheduled'' and t.status = ''pending_approval'' then ''pending_approval''::target_status else v_to end;
    v_patch := case when v_same_time and t.status = v_dest then';
  move_a constant text := 'if not move_target(t.id, v_to, v_patch,';
  move_b constant text := 'if not move_target(t.id, v_dest, v_patch,';
  audit_a constant text := '''status'', v_to)';
  audit_b constant text := '''status'', (select status from posts where id = p_post_id))';
begin
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, decl_a, ''))) / length(decl_a) <> 1
     or (length(d) - length(replace(d, dest_a, ''))) / length(dest_a) <> 1
     or (length(d) - length(replace(d, move_a, ''))) / length(move_a) <> 1
     or (length(d) - length(replace(d, audit_a, ''))) / length(audit_a) <> 1 then
    raise exception '% is not as migration 0020 left it', procedure_name;
  end if;
  execute replace(replace(replace(replace(d, decl_a, decl_b), dest_a, dest_b), move_a, move_b), audit_a, audit_b);
end $do$;
