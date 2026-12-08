-- Hardening from Supabase's security advisor on the first real project (2026-10-30).

-- Every function gets a fixed search_path, so a caller's search_path can't swap in a lookalike table or function.
do $$
declare f text;
begin
  foreach f in array array[
    'forbid_change()',
    'engine_transitions()', 'engine_now()', 'engine_ms(timestamptz)', 'engine_ts(bigint)', 'engine_now_ms()',
    'engine_derive_post_status(target_status[])', 'engine_refresh_post_status(uuid)',
    'engine_get_target(uuid)', 'engine_list_targets(jsonb)', 'engine_get_account(uuid)',
    'engine_update_target(uuid,jsonb,target_status,jsonb,text,actor_kind,uuid)',
    'engine_claim(uuid,int,text,bigint)', 'engine_record_attempt(jsonb)',
    'engine_set_account_status(uuid,account_status,actor_kind,uuid)', 'engine_take_tokens(jsonb)',
    'engine_alert_json(alerts)', 'engine_open_alert(jsonb)', 'engine_mark_notified(uuid)',
    'engine_resolve_alerts(jsonb)', 'engine_list_open_alerts(uuid)',
    'media_record_renditions(uuid,jsonb)']
  loop
    execute format('alter function %s set search_path = public', f);
  end loop;
end $$;

-- The row-level-security helpers run inside policies as the signed-in user, so `authenticated` must keep
-- EXECUTE. Anonymous visitors match no policy and never need them. What a signed-in user can learn by
-- calling one directly is only whether they themselves belong to a workspace or org they name.
do $$
declare f text;
begin
  foreach f in array array[
    'has_role(uuid,member_role[])', 'is_member(uuid)', 'is_org_member(uuid)', 'is_org_owner(uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
