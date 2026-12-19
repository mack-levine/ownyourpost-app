import { NextResponse } from 'next/server';
import { PermissionError, requireWorkspaceAction } from '@/lib/auth';
import { mediaFiles, readme, sentCsvPage, TABLE_PARTS, tablePage } from '@/lib/export';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// "Export everything", one piece at a time: the export page asks for each file (and each page of a long one) and
// zips them in the browser, so no single answer gets big. Owners and admins of the business only.
export async function GET(request: Request, ctx: RouteContext<'/w/[workspaceId]/settings/export/data'>) {
  const { workspaceId } = await ctx.params;
  let workspace;
  try {
    ({ workspace } = await requireWorkspaceAction(workspaceId, 'members.manage'));
  } catch (e) {
    if (e instanceof PermissionError) return NextResponse.json({ error: 'Only an owner or admin can export a business.' }, { status: 403 });
    throw e;
  }
  const q = new URL(request.url).searchParams;
  const part = q.get('part') ?? 'list';
  const headers = { 'cache-control': 'no-store' };
  try {
    if (part === 'list') return NextResponse.json({ business: workspace.name, files: TABLE_PARTS.map((p, i) => ({ i, file: p.file })) }, { headers });
    if (part === 'media') return NextResponse.json(await mediaFiles(workspaceId), { headers });
    if (part === 'csv') {
      const from = Math.max(0, Math.min(100_000_000, Number(q.get('from') ?? 0) || 0));
      const { csv, next } = await sentCsvPage(workspaceId, workspace.timezone, from);
      return new Response(csv, { headers: { ...headers, 'content-type': 'text/csv; charset=utf-8', 'x-export-next': next === null ? '' : String(next) } });
    }
    if (part === 'readme') {
      const missing = (q.get('missing') ?? '').split(',').filter(Boolean);
      return new Response(readme(workspace.name, new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC', missing), { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } });
    }
    const i = Number(part);
    const def = Number.isInteger(i) ? TABLE_PARTS[i] : undefined;
    if (!def) return NextResponse.json({ error: 'Unknown part.' }, { status: 400 });
    return NextResponse.json({ file: def.file, ...(await tablePage(workspaceId, def, q.get('c'))) }, { headers });
  } catch (e) {
    console.error(`export ${part}:`, e instanceof Error ? e.message : 'error');
    return NextResponse.json({ error: 'That part of the export could not be read. Try again.' }, { status: 500, headers });
  }
}
