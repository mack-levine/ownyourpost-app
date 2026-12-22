import { NextResponse, type NextRequest } from 'next/server';
import { tasks } from '@trigger.dev/sdk';
import { z } from 'zod';
import { readUpload } from '@sentstamp/media/fingerprint';
import { checkFileType } from '@sentstamp/media/upload';
import { guardMediaUpload, jsonError, mediaStore, specKeysFor, uploadSecret } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';
import { verifyTicket } from '@/lib/upload-ticket';

const body = z.object({
  ticket: z.string().min(1),
  parts: z.array(z.object({ partNumber: z.number().int().min(1), etag: z.string().min(1) })).max(10_000).optional(),
  fit: z.enum(['blur_pad', 'smart_crop', 'none']).default('blur_pad'),
  // Measured by the browser when it shrank the photo; used for layout and platform checks, not trust.
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  // A video's length, read by the browser; shown to people and used for platform checks, not trust.
  durationMs: z.number().int().min(1).max(24 * 3_600_000).optional(),
});

type Admin = ReturnType<typeof adminClient>;

/** One render job per upload: a repeat that queues it again while the first run exists is dropped by Trigger.dev. */
const renderOnce = (assetId: string) => ({ idempotencyKey: `render-${assetId}` });

/**
 * The answer for an upload that is already saved: its platform-sized versions as they stand, and if some are still
 * waiting (the first call saved the row but failed to queue the render job), the job is queued again under the same
 * idempotency key, so a job that is already queued or running isn't doubled. Null when the versions can't be read.
 */
async function alreadySaved(admin: Admin, workspaceId: string, assetId: string, key: string) {
  const { data, error } = await admin.from('media_renditions').select('spec_key, status, fit').eq('asset_id', assetId);
  if (error) return null;
  const all = (data ?? []) as { spec_key: string; status: string; fit: 'blur_pad' | 'smart_crop' | 'none' }[];
  const waiting = all.filter((r) => r.status === 'pending');
  let queued = false;
  if (waiting.length && process.env.TRIGGER_SECRET_KEY) {
    await tasks.trigger('render-renditions', { workspaceId, assetId, originalKey: key, specKeys: waiting.map((r) => r.spec_key), fit: waiting[0]!.fit }, renderOnce(assetId));
    queued = true;
  }
  return { assetId, renditions: all.length, queued };
}

// Step 3: confirm the object landed, check what it really is, record it, queue renditions.
export async function POST(req: NextRequest, ctx: RouteContext<'/api/w/[workspaceId]/media/uploads/complete'>) {
  const { workspaceId } = await ctx.params;
  const access = await guardMediaUpload(workspaceId);
  if (access instanceof NextResponse) return access;

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Send the upload ticket.');
  const t = verifyTicket(parsed.data.ticket, uploadSecret());
  if (!t || t.workspaceId !== workspaceId || t.userId !== access.userId) {
    return jsonError(403, 'This upload link expired. Start the upload again.');
  }

  // Already recorded (a repeated call, e.g. the browser trying again after an answer got lost): answer with it and
  // touch nothing, so a saved upload never shows as failed and a finished multipart upload isn't finalized twice.
  const admin = adminClient();
  const { data: existing } = await admin.from('media_assets').select('id').eq('id', t.assetId).eq('workspace_id', workspaceId).maybeSingle();
  if (existing) {
    const saved = await alreadySaved(admin, workspaceId, t.assetId, t.key);
    return saved ? NextResponse.json(saved) : jsonError(502, 'We could not check this upload. Try again.');
  }

  const store = mediaStore();
  if (t.method === 'multipart') {
    const parts = parsed.data.parts ?? [];
    if (!t.uploadId || parts.length !== t.partCount) return jsonError(400, 'Some parts are missing. Retry the upload.');
    await store.completeMultipartUpload(t.key, t.uploadId, [...parts].sort((a, b) => a.partNumber - b.partNumber));
  }

  const head = await store.head(t.key);
  if (!head || head.size !== t.bytes) {
    await store.delete(t.key).catch(() => undefined);
    return jsonError(422, 'The file did not arrive complete. Upload it again.');
  }
  // One read of the whole file: its first bytes for the type check and its SHA-256 for the media row.
  // A storage hiccup partway through leaves the file as it is (another call for the same upload may be saving it):
  // the same ticket can complete it again.
  const got = await store.get(t.key).then((s) => readUpload(s, t.bytes)).catch(() => null);
  if (!got) return jsonError(502, 'We could not read the file back to check it. Try again.');
  if (got.bytes !== t.bytes) {
    await store.delete(t.key).catch(() => undefined);
    return jsonError(422, 'The file did not arrive complete. Upload it again.');
  }
  const type = checkFileType(t.mime, got.start);
  if (!type.ok) {
    await store.delete(t.key);
    return jsonError(422, 'That file is not the type its name says. It was not saved.');
  }

  const { error } = await admin.from('media_assets').insert({
    id: t.assetId, workspace_id: workspaceId, r2_key: t.key, checksum_sha256: got.sha256, mime: t.mime, source: 'upload',
    bytes: head.size, width: parsed.data.width ?? null, height: parsed.data.height ?? null,
    duration_ms: t.kind === 'video' ? parsed.data.durationMs ?? null : null,
  });
  if (error) {
    // Two calls for the same upload at once: the other one saved it a moment ago, so this one succeeded too.
    const { data: raced } = await admin.from('media_assets').select('id').eq('id', t.assetId).eq('workspace_id', workspaceId).maybeSingle();
    if (raced) {
      const saved = await alreadySaved(admin, workspaceId, t.assetId, t.key);
      return saved ? NextResponse.json(saved) : jsonError(502, 'We could not check this upload. Try again.');
    }
    return jsonError(500, 'We could not save the file record. Try again.');
  }
  // Platform-sized versions come from the render service (Trigger.dev). Without it, hand-posted
  // accounts use the photo as uploaded, so no versions are queued that would sit pending forever.
  const specKeys = process.env.TRIGGER_SECRET_KEY ? specKeysFor(t.kind) : [];
  if (specKeys.length) {
    await admin.from('media_renditions').insert(
      specKeys.map((spec_key) => ({ asset_id: t.assetId, spec_key, status: 'pending', fit: parsed.data.fit })),
    );
  }
  await admin.from('audit_log').insert({
    org_id: access.workspace.org_id, workspace_id: workspaceId, actor_kind: 'user', actor_id: access.userId,
    action: 'media.upload', subject_type: 'media_asset', subject_id: t.assetId, after: { key: t.key, mime: t.mime, bytes: t.bytes },
  });

  let queued = false;
  if (specKeys.length) {
    await tasks.trigger('render-renditions', { workspaceId, assetId: t.assetId, originalKey: t.key, specKeys, fit: parsed.data.fit }, renderOnce(t.assetId));
    queued = true;
  }
  return NextResponse.json({ assetId: t.assetId, renditions: specKeys.length, queued });
}
