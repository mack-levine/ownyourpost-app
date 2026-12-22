-- Undoes 0073: Threads stops being a follow-up platform. Sends already recorded stay as they are.
create or replace function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon']
$$;
