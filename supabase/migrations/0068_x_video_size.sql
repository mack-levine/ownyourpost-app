-- Migration 0068 (2026-12-17): an automatic X account takes a video up to 1920 pixels on each side, not 1280x1024.
-- X's API page says 32x32 to 1280x1024, yet the same page recommends 720x1280 for vertical video, and a 1080x1920
-- vertical clip is reported to upload and post through the API. Phone videos (1080x1920) were refused here before
-- they ever reached X. The 1:3 to 3:1 shape rule and the rest of auto_media_type stay as they are. Notes: docs/platforms/x.md.
--
-- Changed as a text replace of one marker, like migration 0052, so lists other migrations widened stay as they are.

do $do$
declare
  fn constant text := 'public.auto_media_type(platform,uuid[])';
  marker constant text := 'm.width > 1280 or m.height > 1024';
  d text;
begin
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, marker, ''))) / length(marker) <> 1 then raise exception '% is not as migration 0052 left it', fn; end if;
  execute replace(d, marker, 'm.width > 1920 or m.height > 1920');
end $do$;
