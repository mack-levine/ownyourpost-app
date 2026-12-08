-- Migration 0035 (2026-11-29): the slide guard is a trigger function only.
--
-- slideshow_slide_guard (migration 0032) runs as its owner so it can count up a slideshow's version from a
-- slide change. Called directly it does nothing useful, but Supabase's advisor lists it as callable, so
-- nobody but the database itself may run it.
revoke all on function slideshow_slide_guard() from public, anon, authenticated;
revoke all on function slideshow_content_guard() from public, anon, authenticated;
