import { requireWorkspaceAction } from '@/lib/auth';
import { loadShow, renderShowZip } from '@/lib/slideshow';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: RouteContext<'/w/[workspaceId]/studio/[slideshowId]/export'>) {
  const { workspaceId, slideshowId } = await ctx.params;
  await requireWorkspaceAction(workspaceId, 'workspace.read');
  const loaded = await loadShow(workspaceId, slideshowId);
  if (!loaded || !loaded.slides.length) return new Response('That slideshow is not here.', { status: 404 });
  let zip: Uint8Array;
  try {
    zip = await renderShowZip(workspaceId, loaded.slides, loaded.show.aspect, loaded.show.title || 'slideshow');
  } catch (e) {
    const missing = e instanceof Error && e.message === 'picture_missing';
    return new Response(missing ? 'A picture on one of the slides could not be read. Pick it again, then download.' : 'The slides could not be drawn.', { status: 500 });
  }
  const name = (loaded.show.title || 'slideshow').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'slideshow';
  return new Response(Buffer.from(zip), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${name}.zip"`,
      'cache-control': 'private, no-store',
    },
  });
}
