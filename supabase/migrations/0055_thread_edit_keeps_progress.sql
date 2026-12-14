-- Migration 0055 (2026-12-14): a thread that has started going out can't be edited.
-- revise_post rebuilds each target's overrides, which dropped overrides.threadPosted (the parts already out)
-- before set_thread_parts could see it, so a retry after an edit sent those parts again. Same as 0054 plus the
-- check first. 0054 stays as it was applied.
create or replace function revise_post_with_threads(
  p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_caption text, p_scheduled_at timestamptz,
  p_targets jsonb, p_media uuid[], p_child_ok boolean, p_parts jsonb
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (
    select 1 from post_targets where post_id = p_post_id and status <> 'cancelled'
      and jsonb_array_length(case when jsonb_typeof(overrides -> 'threadPosted') = 'array' then overrides -> 'threadPosted' else '[]'::jsonb end) > 0
  ) then
    raise exception 'post_in_flight';
  end if;
  perform revise_post(p_actor, p_workspace_id, p_post_id, p_caption, p_scheduled_at, p_targets, coalesce(p_media, '{}'), p_child_ok);
  perform set_thread_parts(p_actor, p_workspace_id, p_post_id, p_parts);
end $$;
