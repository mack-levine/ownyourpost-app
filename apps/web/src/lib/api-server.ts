import 'server-only';
import { MAX_UPLOAD_BYTES, type ApiDeps } from '@/lib/api-v1';
import { MAX_VIDEO_BYTES, type UploadDeps } from '@/lib/api-upload';
import { mediaStore, uploadSecret } from '@/lib/media-server';
import { safeImage, safeVideo } from '@/lib/safe-fetch';
import { adminClient } from '@/lib/supabase/admin';

// The real database and storage for the public API's handlers (lib/api-v1.ts). The service role is right
// here because every database function the API calls checks the key itself.
export function apiDeps(withStore = false): ApiDeps {
  const db = adminClient();
  return {
    rpc: (fn, args) => db.rpc(fn, args),
    ...(withStore ? { store: mediaStore(), fetchImage: (url: string) => safeImage(url, { maxBytes: MAX_UPLOAD_BYTES, totalMs: 15_000 }) } : {}),
  };
}

/** Storage for the MCP server's start_upload and finish_upload (lib/api-upload.ts). Undefined when uploads are not set up. */
export function uploadDeps(): UploadDeps | undefined {
  if (!process.env.UPLOAD_SIGNING_SECRET) return undefined;
  const store = mediaStore();
  return {
    presignPut: (key, mime) => store.presignPut(key, { contentType: mime }),
    head: (key) => store.head(key),
    read: (key) => store.get(key),
    delete: (key) => store.delete(key),
    secret: uploadSecret(),
    fetchVideo: (url) => safeVideo(url, { maxBytes: MAX_VIDEO_BYTES, totalMs: 60_000 }),
  };
}
