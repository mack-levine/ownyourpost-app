import type { Metadata } from 'next';
import Link from 'next/link';
import { CATALOG_NICHES, FORMAT_LIBRARY } from '@sentstamp/slideshow';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { userClient } from '@/lib/supabase/server';
import { addReference } from '../actions';
import { FormatBrowser } from '../format-browser';

export const metadata: Metadata = { title: 'Formats' };

export default async function FormatsPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/formats'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const { data: mine } = await (await userClient()).from('slideshow_formats').select('id, name, niche, kind, summary, created_at').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(30);
  const writer = can(role, 'post.draft');
  const notice = sp.notice === 'reference' ? 'Saved as your format. It is at the top of this page and in New slideshow.'
    : sp.notice === 'thin' ? '' : '';

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>Formats</h1>
          <p className="sub">Shapes that already work: a list, a story, a before and after. Add one of your own from a caption and screenshots. Nothing here is fetched from TikTok or Pinterest.</p>
        </div>
        {writer && <Link className="button" href={`/w/${workspaceId}/studio/new`}>Use one</Link>}
      </div>
      {sp.notice === 'reference' && <p className="notice ok" role="status">{notice}</p>}
      {sp.notice === 'thin' && <p className="notice bad" role="alert">Paste the caption or a note of at least a sentence.</p>}
      {sp.notice === 'failed' && <p className="notice bad" role="alert">That did not save.</p>}

      <FormatBrowser
        workspaceId={workspaceId}
        writable={writer}
        niches={CATALOG_NICHES.map((n) => ({ id: n.id, label: n.label }))}
        formats={FORMAT_LIBRARY.map((f) => ({ id: f.id, name: f.name, niche: f.niche, kind: f.kind, summary: f.summary, slides: f.slides.length }))}
      />

      {(mine ?? []).length > 0 && (
        <section className="stack">
          <h2>Yours</h2>
          <ul className="format-grid">
            {(mine ?? []).map((f) => (
              <li key={f.id} className="format-card">
                <span className="chip">{f.kind}</span>
                <strong>{f.name}</strong>
                <p className="muted">{f.summary}</p>
                {writer && <Link href={`/w/${workspaceId}/studio/new?format=${f.id}`}>Write this</Link>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {writer && (
        <form action={addReference.bind(null, workspaceId)} className="card">
          <h2>Add a reference</h2>
          <p className="muted">Paste the caption and, if you have them, upload screenshots. The structure is remade for this brand. A TikTok or Pinterest link is not opened.</p>
          <label>Caption<textarea name="caption" rows={5} placeholder={'1. The phone stays in the kitchen\n2. Read the letter once'} /></label>
          <label>What you want kept<textarea name="note" rows={2} placeholder="The count of five, and the quiet last line." /></label>
          <label>Screenshots<input type="file" name="shots" accept="image/jpeg,image/png,image/webp" multiple /></label>
          <button type="submit">Save this structure</button>
        </form>
      )}
    </>
  );
}
