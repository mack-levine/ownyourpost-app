import { createHash, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { imageInfo } from '@/lib/image-size';
import { jsonError, mediaStore } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';

// Takes one finished graphic from the daily desk (desk/graphics/upload.mjs on the owner's PC) and adds it to a
// business's media library, ready for create_post. The desk sends its key as a bearer token; only the
// key's SHA-256 is stored, in the database (migration 0015). Graphics only: JPEG or PNG, at most
// 1,000,000 bytes, with alt text, so Bluesky and Threads take them as they are.
export const dynamic = 'force-dynamic';

const MAX_BYTES = 1_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const body = z.object({
  workspaceId: z.string().regex(UUID),
  altText: z.string().trim().min(1).max(1000),
  name: z.string().regex(/^[a-z0-9-]{1,60}$/).default('graphic'),
  data: z.string().min(1).max(Math.ceil(MAX_BYTES / 3) * 4 + 4), // base64
});

const ERRORS: Record<string, [number, string]> = {
  not_allowed: [403, 'The desk is not a member of that business.'],
  photo_type_auto: [415, 'Only JPEG or PNG.'],
  photo_too_big_auto: [413, 'Over 1,000,000 bytes.'],
  alt_text_needed: [400, 'Alt text is required, up to 1,000 characters.'],
};

export async function POST(request: Request) {
  const db = adminClient();
  const key = /^Bearer (\S{32,200})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!key) return jsonError(401, 'not allowed');
  const { data: actor, error: authError } = await db.rpc('desk_actor', { p_key_hash: createHash('sha256').update(key).digest('hex') });
  if (authError) return jsonError(500, 'could not check the key');
  if (typeof actor !== 'string') return jsonError(401, 'not allowed');

  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Send workspaceId, altText, name and data (base64).');
  const bytes = new Uint8Array(Buffer.from(parsed.data.data, 'base64'));
  if (!bytes.length || bytes.length > MAX_BYTES) return jsonError(413, 'Over 1,000,000 bytes.');
  const info = imageInfo(bytes);
  if (!info) return jsonError(415, 'Only JPEG or PNG.');
  const ratio = info.width / info.height;
  if (ratio < 0.1 || ratio > 10) return jsonError(422, 'Width divided by height must be between 0.1 and 10.');

  const assetId = randomUUID();
  const ext = info.mime === 'image/png' ? 'png' : 'jpg';
  const storageKey = `ws/${parsed.data.workspaceId}/originals/${assetId}/${parsed.data.name}.${ext}`;
  const store = mediaStore();
  await store.put(storageKey, bytes, { contentType: info.mime });
  const { error } = await db.rpc('desk_add_graphic', {
    p_actor: actor, p_workspace_id: parsed.data.workspaceId, p_asset_id: assetId, p_key: storageKey, p_mime: info.mime,
    p_bytes: bytes.length, p_width: info.width, p_height: info.height,
    p_checksum: createHash('sha256').update(bytes).digest('hex'), p_alt: parsed.data.altText,
  });
  if (error) {
    await store.delete(storageKey).catch(() => undefined);
    const known = Object.entries(ERRORS).find(([code]) => error.message.includes(code));
    return known ? jsonError(known[1][0], known[1][1]) : jsonError(500, 'Could not record the graphic. Nothing was kept.');
  }
  return NextResponse.json({ assetId, mime: info.mime, width: info.width, height: info.height, bytes: bytes.length });
}
