-- Migration 0027 (2026-11-12): the media bucket takes videos.
--
-- Videos (MP4, MOV, WebM) can now be uploaded to the library and added to a post, for posting by hand
-- (The owner: "any time we include an image/photo/video, show the preview with the image in sentstamp"). The
-- bucket allowed photos only. Its size limit stays 50 MB, the free plan's ceiling, which the upload route
-- and the browser also enforce. Skipped where there is no storage schema (the test database).
do $do$
begin
  if to_regclass('storage.buckets') is not null then
    execute $sql$
      update storage.buckets
         set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
                                        'video/mp4', 'video/quicktime', 'video/webm']
       where id = 'media'
    $sql$;
  end if;
end $do$;
