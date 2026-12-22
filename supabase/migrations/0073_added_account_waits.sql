-- An account added to a waiting post waits with it (the owner, 2026-12-22). 0059 made editing a post never approve
-- it, but only for the accounts already on it: revise_post adds a new account as a draft, and update_post then puts
-- a draft on the schedule when the person saving schedules directly. So an owner who added Bluesky to a post waiting
-- for approval sent it to Bluesky unapproved, and swapping the only account did the same for the whole post.
-- Now an account added to a post that has any account waiting starts as waiting too, at the post's time. Whether the
-- post is waiting is read before any account is taken off, so a swap counts. decide_post (Approve) is still the only
-- yes. Accounts added to drafts and scheduled posts move exactly as before.
-- Done as text replacements of the stored definition, like 0059, so the rest of revise_post stays as written.
do $do$
declare
  procedure_name constant text := 'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)';
  d text;
  decl_a constant text := '  cur post_targets;
begin';
  decl_b constant text := '  cur post_targets;
  v_added target_status;
begin';
  read_a constant text := '  select array_agg((x ->> ''accountId'')::uuid) into v_wanted from jsonb_array_elements(p_targets) x;';
  read_b constant text := '  v_added := case when exists (select 1 from post_targets where post_id = p_post_id and status = ''pending_approval'')
                  then ''pending_approval'' else ''draft'' end;
  select array_agg((x ->> ''accountId'')::uuid) into v_wanted from jsonb_array_elements(p_targets) x;';
  add_a constant text := 'values (p_post_id, a.id, ''draft'', v_type, v_overrides || trial_reel_override(a.platform::text, v_type, t, null), null,';
  add_b constant text := 'values (p_post_id, a.id, v_added, v_type, v_overrides || trial_reel_override(a.platform::text, v_type, t, null),
          case when v_added = ''pending_approval'' then v_post.scheduled_at end,';
  log_a constant text := 'values (v_target, null, ''draft'', ''account added to the post''';
  log_b constant text := 'values (v_target, null, v_added, ''account added to the post''';
begin
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, decl_a, ''))) / length(decl_a) <> 1
     or (length(d) - length(replace(d, read_a, ''))) / length(read_a) <> 1
     or (length(d) - length(replace(d, add_a, ''))) / length(add_a) <> 1
     or (length(d) - length(replace(d, log_a, ''))) / length(log_a) <> 1 then
    raise exception '% is not as migration 0070 left it', procedure_name;
  end if;
  execute replace(replace(replace(replace(d, decl_a, decl_b), read_a, read_b), add_a, add_b), log_a, log_b);
end $do$;
