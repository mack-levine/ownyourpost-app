import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { planUpload } from '@sentstamp/media/upload';
import { guardMediaUpload, jsonError, mediaStore, TICKET_TTL_SEC, UPLOAD_LIMITS, uploadSecret } from '@/lib/media-server';
import { signTicket } from '@/lib/upload-ticket';

const body = z.object({
  filename: z.string().min(1).max(255),
  mime: z.string().min(1).max(100),
  bytes: z.number().int().positive(),
});

// Step 1: the browser says what it wants to upload; we answer with where to put it.
export async function POST(req: NextRequest, ctx: RouteContext<'/api/w/[workspaceId]/media/uploads'>) {
  const { workspaceId } = await ctx.params;
  const access = await guardMediaUpload(workspaceId);
  if (access instanceof NextResponse) return access;

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Send filename, mime and bytes.');
  const result = planUpload({ workspaceId, ...parsed.data }, UPLOAD_LIMITS);
  if (!result.ok) return jsonError(422, result.error.message);
  const plan = result.plan;

  const store = mediaStore();
  const base = {
    workspaceId, userId: access.userId, assetId: plan.assetId, key: plan.key, mime: plan.mime,
    kind: plan.kind, bytes: plan.bytes, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SEC,
  };
  if (plan.method === 'single') {
    const url = await store.presignPut(plan.key, { contentType: plan.mime });
    return NextResponse.json({ method: 'single', url, ticket: signTicket({ ...base, method: 'single' }, uploadSecret()) });
  }
  const uploadId = await store.createMultipartUpload(plan.key, { contentType: plan.mime });
  const ticket = signTicket({ ...base, method: 'multipart', uploadId, partCount: plan.partCount }, uploadSecret());
  return NextResponse.json({ method: 'multipart', partSize: plan.partSize, partCount: plan.partCount, ticket });
}
