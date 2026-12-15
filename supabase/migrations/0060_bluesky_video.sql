-- Bluesky posts one video by itself (the owner, 2026-12-15). The connector already sends one MP4 as an
-- app.bsky.embed.video uploaded with uploadBlob, the "simple method" in Bluesky's video guide
-- (https://bsky.network/docs/about-bluesky-content/video/, read 2026-12-15); only this check refused it.
-- Bluesky-hosted accounts need a verified email before they can post video; Bluesky says so when it refuses.
-- The size cap is Own Your Post's own 50 MiB upload limit (0028); the guide states no Bluesky limit. Done as text replacements of the stored definition, like 0059.
do $do$
declare
  procedure_name constant text := 'public.auto_media_type(platform,uuid[])';
  d text;
  list_a constant text := 'v_videos > 0 and v_p in (''mastodon'', ''telegram'', ''discord'', ''slack'')';
  list_b constant text := 'v_videos > 0 and v_p in (''mastodon'', ''telegram'', ''discord'', ''slack'', ''bluesky'')';
  mime_a constant text := 'when ''telegram'' then array[''video/mp4'']';
  mime_b constant text := 'when ''telegram'' then array[''video/mp4''] when ''bluesky'' then array[''video/mp4'']';
  size_a constant text := 'when ''telegram'' then 50000000 when ''discord'' then 20971520';
  size_b constant text := 'when ''telegram'' then 50000000 when ''bluesky'' then 52428800 when ''discord'' then 20971520';
begin
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, list_a, ''))) / length(list_a) <> 1
     or (length(d) - length(replace(d, mime_a, ''))) / length(mime_a) <> 1
     or (length(d) - length(replace(d, size_a, ''))) / length(size_a) <> 1 then
    raise exception '% is not as migration 0041 left it', procedure_name;
  end if;
  execute replace(replace(replace(d, list_a, list_b), mime_a, mime_b), size_a, size_b);
end $do$;
