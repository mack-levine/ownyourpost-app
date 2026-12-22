import { createHash, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readUpload } from '@sentstamp/media/fingerprint';
import { checkFileType } from '@sentstamp/media/upload';
import { jsonError, mediaStore, TICKET_TTL_SEC, uploadSecret } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';
import { signTicket, verifyTicket } from '@/lib/upload-ticket';

// Takes one video from the desk (desk/graphics/upload-video.mjs on the owner's PC) into a business's media
// library. A video is too big to pass through this function, so it goes in two steps: "plan" answers
// with a short-lived link to put the file straight into storage and a signed ticket saying what was
// agreed (business, path, type, size); "complete" takes only that ticket, checks what arrived and records
// it (desk_add_video, migration 0028). The storage path is made here, never taken from the caller, and a
// signed upload link cannot overwrite a file that is already there. The desk sends its key as a bearer
// token, as for graphics.
export const dynamic = 'force-dynamic';

const MAX_BYTES = 50 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIMES = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' } as const;

const plan = z.object({
  step: z.literal('plan'),
  workspaceId: z.string().regex(UUID),
  name: z.string().regex(/^[a-z0-9-]{1,60}$/),
  mime: z.enum(['video/mp4', 'video/quicktime', 'video/webm']),
  bytes: z.number().int().min(1).max(MAX_BYTES),
});
const complete = z.object({
  step: z.literal('complete'),
  ticket: z.string().min(1).max(4000),
  altText: z.string().trim().min(1).max(1000),
  width: z.number().int().min(1).max(10_000).optional(),
  height: z.number().int().min(1).max(10_000).optional(),
  durationMs: z.number().int().min(1).max(24 * 3_600_000).optional(),
});

const ERRORS: Record<string, [number, string]> = {
  not_allowed: [403, 'The desk is not a member of that business.'],
  not_a_video: [415, 'Only MP4, MOV or WebM.'],
  video_too_big: [413, 'Over 50 MB.'],
  alt_text_needed: [400, 'A description is required, up to 1,000 characters.'],
  bad_key: [400, 'That storage path does not belong to this upload.'],
};

export async function POST(request: Request) {
  const db = adminClient();
  const key = /^Bearer (\S{32,200})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!key) return jsonError(401, 'not allowed');
  const { data: actor, error: authError } = await db.rpc('desk_actor', { p_key_hash: createHash('sha256').update(key).digest('hex') });
  if (authError) return jsonError(500, 'could not check the key');
  if (typeof actor !== 'string') return jsonError(401, 'not allowed');

  // Only a business the desk belongs to with the right to add media; checked before storage is touched.
  const mayAdd = async (workspaceId: string) => {
    const { data: member } = await db.from('memberships').select('role').eq('workspace_id', workspaceId).eq('user_id', actor).maybeSingle();
    return !!member && ['owner', 'admin', 'editor'].includes(member.role as string);
  };

  const raw = await request.json().catch(() => null);
  const store = mediaStore();

  const p = plan.safeParse(raw);
  if (p.success) {
    if (!(await mayAdd(p.data.workspaceId))) return jsonError(403, ERRORS.not_allowed![1]);
    const assetId = randomUUID();
    const storageKey = `ws/${p.data.workspaceId}/originals/${assetId}/${p.data.name}.${MIMES[p.data.mime]}`;
    const url = await store.presignPut(storageKey, { contentType: p.data.mime });
    const ticket = signTicket({
      workspaceId: p.data.workspaceId, userId: actor, assetId, key: storageKey, mime: p.data.mime, kind: 'video',
      bytes: p.data.bytes, method: 'single', exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SEC,
    }, uploadSecret());
    return NextResponse.json({ assetId, url, ticket });
  }

  const c = complete.safeParse(raw);
  if (!c.success) return jsonError(400, 'Send step "plan" (workspaceId, name, mime, bytes) or "complete" (ticket, altText).');
  const t = verifyTicket(c.data.ticket, uploadSecret());
  if (!t || t.userId !== actor || t.kind !== 'video') return jsonError(403, 'This upload ticket expired or is not the desk’s. Start again.');
  if (!(await mayAdd(t.workspaceId))) return jsonError(403, ERRORS.not_allowed![1]);
  // Already recorded (a repeated call): answer with it and leave the file alone.
  const { data: existing } = await db.from('media_assets').select('id').eq('id', t.assetId).maybeSingle();
  if (existing) return NextResponse.json({ assetId: t.assetId, mime: t.mime, bytes: t.bytes });

  const head = await store.head(t.key);
  if (!head || head.size !== t.bytes) {
    if (head) await store.delete(t.key).catch(() => undefined);
    return jsonError(422, 'The video did not arrive complete. Nothing was kept.');
  }
  // One read of the whole file: its first bytes for the type check and its SHA-256 for the media row.
  // A storage hiccup partway through leaves the file as it is (another call for the same upload may be saving it):
  // the same ticket can complete it again.
  const got = await store.get(t.key).then((s) => readUpload(s, t.bytes)).catch(() => null);
  if (!got) return jsonError(502, 'The video could not be read back to check it. Call complete again with the same ticket.');
  if (got.bytes !== t.bytes) {
    await store.delete(t.key).catch(() => undefined);
    return jsonError(422, 'The video did not arrive complete. Nothing was kept.');
  }
  const type = checkFileType(t.mime, got.start);
  if (!type.ok) {
    await store.delete(t.key).catch(() => undefined);
    return jsonError(422, 'That file is not the video type it says. Nothing was kept.');
  }
  const { error } = await db.rpc('desk_add_video', {
    p_actor: actor, p_workspace_id: t.workspaceId, p_asset_id: t.assetId, p_key: t.key, p_mime: t.mime, p_bytes: head.size,
    p_width: c.data.width ?? null, p_height: c.data.height ?? null, p_duration_ms: c.data.durationMs ?? null,
    p_checksum: got.sha256, p_alt: c.data.altText,
  });
  if (error) {
    // A second call with the same ticket may have recorded it a moment ago: then keep the file.
    const { data: raced } = await db.from('media_assets').select('id').eq('id', t.assetId).maybeSingle();
    if (raced) return NextResponse.json({ assetId: t.assetId, mime: t.mime, bytes: head.size });
    await store.delete(t.key).catch(() => undefined);
    const known = Object.entries(ERRORS).find(([code]) => error.message.includes(code));
    return known ? jsonError(known[1][0], known[1][1]) : jsonError(500, 'Could not record the video. Nothing was kept.');
  }
  return NextResponse.json({ assetId: t.assetId, mime: t.mime, bytes: head.size });
}
