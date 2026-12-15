-- Threads posts one video by itself (the owner, 2026-12-15). The connector now makes a VIDEO container from the
-- signed address and publishes it once Threads reports it FINISHED (docs/platforms/threads.md: MP4 or MOV,
-- 5 minutes, 1 GB). The size cap is Own Your Post's own 50 MiB upload limit (0028). Text replacements of the
-- stored definition, like 0060.
do $do$
declare
  procedure_name constant text := 'public.auto_media_type(platform,uuid[])';
  d text;
  list_a constant text := 'v_p in (''mastodon'', ''telegram'', ''discord'', ''slack'', ''bluesky'')';
  list_b constant text := 'v_p in (''mastodon'', ''telegram'', ''discord'', ''slack'', ''bluesky'', ''threads'')';
  mime_a constant text := 'when ''bluesky'' then array[''video/mp4'']';
  mime_b constant text := 'when ''bluesky'' then array[''video/mp4''] when ''threads'' then array[''video/mp4'', ''video/quicktime'']';
  size_a constant text := 'when ''bluesky'' then 52428800';
  size_b constant text := 'when ''bluesky'' then 52428800 when ''threads'' then 52428800';
begin
  d := pg_get_functiondef(procedure_name::regprocedure);
  if (length(d) - length(replace(d, list_a, ''))) / length(list_a) <> 1
     or (length(d) - length(replace(d, mime_a, ''))) / length(mime_a) <> 1
     or (length(d) - length(replace(d, size_a, ''))) / length(size_a) <> 1 then
    raise exception '% is not as migration 0060 left it', procedure_name;
  end if;
  execute replace(replace(replace(d, list_a, list_b), mime_a, mime_b), size_a, size_b);
end $do$;
