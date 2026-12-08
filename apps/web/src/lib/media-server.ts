import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { SupabaseObjectStore, type ObjectStore, type SupabaseBucket } from '@sentstamp/media/storage';
import { SPECS } from '@sentstamp/media/specs';
import type { UploadLimits } from '@sentstamp/media/upload';
import { PermissionError, requireWorkspaceAction, type WorkspaceAccess } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';

export const TICKET_TTL_SEC = 60 * 60;
export const MEDIA_BUCKET = 'media';

// Supabase Storage on the free plan (decided 2026-10-31). The R2 store stays in @sentstamp/media for later.
export function mediaStore(): ObjectStore {
  return new SupabaseObjectStore(adminClient().storage.from(MEDIA_BUCKET) as unknown as SupabaseBucket);
}

/**
 * Short-lived links to show (or, with downloadAs, save) photos, in one storage call. Call only for keys the
 * signed-in person may see: read the media_assets rows with their own client first so row security applies.
 */
export async function signedMediaUrls(keys: string[], downloadAs?: (key: string) => string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!keys.length) return out;
  const bucket = adminClient().storage.from(MEDIA_BUCKET);
  if (!downloadAs) {
    const { data } = await bucket.createSignedUrls(keys, 600);
    for (const r of data ?? []) if (r.path && r.signedUrl) out.set(r.path, r.signedUrl);
    return out;
  }
  // Downloads carry a file name per key, which the batch call can't, so these go one by one.
  await Promise.all(keys.map(async (k) => {
    const { data } = await bucket.createSignedUrl(k, 600, { download: downloadAs(k) });
    if (data?.signedUrl) out.set(k, data.signedUrl);
  }));
  return out;
}

// Free plan: 50 MB per file and no multipart, so everything stays a single upload. Photos are shrunk in
// the browser first, so real ones are far below this. Videos go as they are, up to 50 MB; Own Your Post keeps
// them for posts made by hand and does not post them itself yet.
export const UPLOAD_LIMITS: Partial<UploadLimits> = {
  maxImageBytes: 50 * 1024 * 1024,
  maxVideoBytes: 50 * 1024 * 1024,
  multipartThreshold: 50 * 1024 * 1024 + 1,
};

export function uploadSecret(): string {
  return z.string().min(32, 'UPLOAD_SIGNING_SECRET must be at least 32 characters').parse(process.env.UPLOAD_SIGNING_SECRET);
}

// Rendition specs to prepare for a new asset. Until accounts are connected (M4) this is every
// spec of the asset's kind; later it narrows to the workspace's connected platforms.
export function specKeysFor(kind: 'image' | 'video'): string[] {
  return Object.values(SPECS).filter((s) => s.kind === kind).map((s) => s.key);
}

export function jsonError(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

// Permission check for route handlers: 403 JSON instead of a thrown page error.
export async function guardMediaUpload(workspaceId: string): Promise<WorkspaceAccess | NextResponse> {
  try {
    return await requireWorkspaceAction(workspaceId, 'media.upload');
  } catch (e) {
    if (e instanceof PermissionError) return jsonError(403, e.message);
    throw e;
  }
}
