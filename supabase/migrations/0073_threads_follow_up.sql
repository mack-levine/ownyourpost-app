-- Threads follow-up replies (2026-12-22). Threads joins the platforms where Own Your Post replies under its own post.
-- The reply needs the threads_manage_replies permission: sign-in asks for it from this release, and an account
-- connected before that is refused by Threads (nothing goes out; the reply is marked failed with a "connect Threads
-- again" note). Removing it: supabase/rollbacks/0073_threads_follow_up_down.sql.
create or replace function follow_up_platforms() returns text[] language sql immutable as $$
  select array['x', 'bluesky', 'mastodon', 'threads']
$$;
