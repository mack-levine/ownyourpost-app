-- Migration 0037 (2026-12-02): a slideshow with a blank left cannot go on the calendar.
--
-- The writer that works without a text model used to fill slides with example lines, so claims nobody made
-- and filler could be scheduled. It now leaves "[Fill in: ...]" wherever the brand brief does not hold the
-- fact (packages/slideshow/src/blanks.ts). The app refuses to schedule while one is left; this is the same
-- rule in the database, so no other path can skip it. A slide with no words and no picture counts as a blank. It runs as the slideshow is linked to its post, and
-- raising here undoes the post as well.
create function slideshow_blank_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.post_id is null and new.post_id is not null then
    if new.caption ~* '\[\s*fill in\s*:'
       or exists (select 1 from slideshow_slides where slideshow_id = new.id
                 and (body ~* '\[\s*fill in\s*:' or (body ~ '^[\s\u200B-\u200D\u2060\uFEFF]*$' and media_asset_id is null))) then
      raise exception 'has_blanks';
    end if;
  end if;
  return new;
end $$;
create trigger slideshows_blank_guard before update on slideshows
  for each row execute function slideshow_blank_guard();

revoke all on function slideshow_blank_guard() from public, anon, authenticated;
