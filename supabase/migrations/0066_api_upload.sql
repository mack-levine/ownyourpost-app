-- Migration 0066 (2026-12-16): files from an agent's own disk, videos included. The posting MCP server's
-- start_upload hands out a signed upload link into the business's folder; finish_upload checks what arrived
-- (size, type from its first bytes, a photo's shape) and records it here. Same rules as api_add_media, plus
-- MP4 and MOV videos up to 50 MB, the most the app's storage plan takes in one file (lib/media-server.ts).
-- A video's size and length come from the caller and are only used for the platform checks, as with
-- the app's own upload; when they are missing, auto_media_type lets the video through and the platform checks it.

create function api_add_upload(
  p_key_id uuid, p_asset_id uuid, p_storage_key text, p_mime text, p_bytes bigint, p_width integer, p_height integer,
  p_duration_ms integer, p_checksum text, p_alt text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  k api_keys := api_key_row(p_key_id, true);
  v_video boolean := p_mime in ('video/mp4', 'video/quicktime');
begin
  if p_mime not in ('image/jpeg', 'image/png', 'video/mp4', 'video/quicktime') then raise exception 'upload_type'; end if;
  if coalesce(p_bytes, 0) < 1 then raise exception 'upload_too_big'; end if;
  if v_video and p_bytes > 52428800 then raise exception 'upload_too_big'; end if;
  if not v_video and p_bytes > 4000000 then raise exception 'photo_too_big'; end if;
  if not v_video and (coalesce(p_width, 0) < 1 or coalesce(p_height, 0) < 1) then raise exception 'photo_shape'; end if;
  if (p_width is not null and (p_width < 1 or p_width > 20000)) or (p_height is not null and (p_height < 1 or p_height > 20000)) then
    raise exception 'photo_shape';
  end if;
  if p_duration_ms is not null and (not v_video or p_duration_ms < 1 or p_duration_ms > 86400000) then raise exception 'bad_duration'; end if;
  if length(coalesce(p_alt, '')) > 1000 then raise exception 'alt_too_long'; end if;
  if coalesce(p_checksum, '') !~ '^[0-9a-f]{64}$' then raise exception 'bad_checksum'; end if;
  if left(coalesce(p_storage_key, ''), length('ws/' || k.workspace_id || '/originals/' || p_asset_id || '/'))
       <> 'ws/' || k.workspace_id || '/originals/' || p_asset_id || '/' then
    raise exception 'bad_storage_key';
  end if;
  insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, duration_ms, bytes, alt_text, source)
    values (p_asset_id, k.workspace_id, p_storage_key, p_checksum, p_mime, p_width, p_height, p_duration_ms, p_bytes,
      nullif(trim(coalesce(p_alt, '')), ''), 'imported');
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, k.workspace_id, 'api_key', k.id, 'api.media.upload', 'media_asset', p_asset_id,
      jsonb_build_object('key', k.prefix, 'mime', p_mime, 'bytes', p_bytes)
    from workspaces w where w.id = k.workspace_id;
end $$;

revoke all on function api_add_upload(uuid, uuid, text, text, bigint, integer, integer, integer, text, text) from public, anon, authenticated;
grant execute on function api_add_upload(uuid, uuid, text, text, bigint, integer, integer, integer, text, text) to service_role;
