import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guardMediaUpload, jsonError, mediaStore, uploadSecret } from '@/lib/media-server';
import { verifyTicket } from '@/lib/upload-ticket';

const body = z.object({
  ticket: z.string().min(1),
  partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(100),
});

// Step 2 (large files): short-lived URLs for the next batch of parts.
export async function POST(req: NextRequest, ctx: RouteContext<'/api/w/[workspaceId]/media/uploads/parts'>) {
  const { workspaceId } = await ctx.params;
  const access = await guardMediaUpload(workspaceId);
  if (access instanceof NextResponse) return access;

  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(400, 'Send ticket and partNumbers.');
  const t = verifyTicket(parsed.data.ticket, uploadSecret());
  if (!t || t.workspaceId !== workspaceId || t.userId !== access.userId || t.method !== 'multipart' || !t.uploadId) {
    return jsonError(403, 'This upload link expired. Start the upload again.');
  }
  if (parsed.data.partNumbers.some((n) => n > (t.partCount ?? 0))) return jsonError(400, 'Part number out of range.');

  const store = mediaStore();
  const urls = await Promise.all(parsed.data.partNumbers.map((n) => store.presignUploadPart(t.key, t.uploadId!, n)));
  return NextResponse.json({ urls: Object.fromEntries(parsed.data.partNumbers.map((n, i) => [n, urls[i]])) });
}
