-- Render job results (closes the M2 gap where renditions stayed 'pending'). Service role only.
-- p_result: { probe: {...} | null, error: string | null,
--             renditions: [{ spec_key, r2_key, status: 'ready'|'failed', fit, error }],
--             thumbnails: [{ key, atMs }] }

create function media_record_renditions(p_asset_id uuid, p_result jsonb) returns void
language plpgsql as $$
declare
  v_ws uuid;
  r jsonb;
begin
  select workspace_id into v_ws from media_assets where id = p_asset_id for update;
  if v_ws is null then raise exception 'media_asset_not_found'; end if;

  for r in select x from jsonb_array_elements(coalesce(p_result -> 'renditions', '[]')) x loop
    if r ->> 'status' not in ('ready', 'failed') then raise exception 'bad_rendition_status: %', r ->> 'status'; end if;
    insert into media_renditions (asset_id, spec_key, r2_key, status, fit, error)
    values (p_asset_id, r ->> 'spec_key', r ->> 'r2_key', r ->> 'status', r ->> 'fit', r ->> 'error')
    on conflict (asset_id, spec_key) do update set
      r2_key = excluded.r2_key, status = excluded.status, fit = excluded.fit, error = excluded.error;
  end loop;

  update media_assets set
    probe = coalesce(p_result -> 'probe', probe),
    width = coalesce((p_result -> 'probe' ->> 'displayWidth')::int, width),
    height = coalesce((p_result -> 'probe' ->> 'displayHeight')::int, height),
    duration_ms = coalesce((p_result -> 'probe' ->> 'durationMs')::int, duration_ms),
    thumbnails = case when jsonb_array_length(coalesce(p_result -> 'thumbnails', '[]')) > 0 then p_result -> 'thumbnails' else thumbnails end,
    quality_flags = case when p_result ->> 'error' is null then quality_flags
                         else array(select distinct unnest(quality_flags || array['render_failed'])) end
  where id = p_asset_id;
end $$;

revoke all on function media_record_renditions(uuid, jsonb) from public, anon, authenticated;
grant execute on function media_record_renditions(uuid, jsonb) to service_role;
