import { NextResponse, type NextRequest } from 'next/server';
import { tasks } from '@trigger.dev/sdk';
import { z } from 'zod';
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

async function firstBytes(stream: AsyncIterable<Buffer | Uint8Array | string>, n = 64): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let len = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    chunks.push(b);
    len += b.length;
    if (len >= n) break;
  }
  return new Uint8Array(Buffer.concat(chunks).subarray(0, n));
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
  const type = checkFileType(t.mime, await firstBytes(await store.get(t.key)));
  if (!type.ok) {
    await store.delete(t.key);
    return jsonError(422, 'That file is not the type its name says. It was not saved.');
  }

  const admin = adminClient();
  const { error } = await admin.from('media_assets').insert({
    id: t.assetId, workspace_id: workspaceId, r2_key: t.key, checksum_sha256: 'pending', mime: t.mime, source: 'upload',
    bytes: head.size, width: parsed.data.width ?? null, height: parsed.data.height ?? null,
    duration_ms: t.kind === 'video' ? parsed.data.durationMs ?? null : null,
  });
  if (error) return jsonError(500, 'We could not save the file record. Try again.');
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
    await tasks.trigger('render-renditions', { workspaceId, assetId: t.assetId, originalKey: t.key, specKeys, fit: parsed.data.fit });
    queued = true;
  }
  return NextResponse.json({ assetId: t.assetId, renditions: specKeys.length, queued });
}
