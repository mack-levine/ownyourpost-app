import type { Metadata } from 'next';
import Link from 'next/link';
import { FORMAT_LIBRARY, NICHES } from '@sentstamp/slideshow';
import { Icon } from '@/app/ui/icons';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { loadBrand, loadShows } from '@/lib/slideshow';

export const metadata: Metadata = { title: 'Slideshows' };

const POLICY: Record<string, string> = {
  real_photos: 'Real photos only',
  illustrated: 'Illustrated',
  generated_ok: 'Generated pictures allowed',
};

export default async function StudioHome({ params }: PageProps<'/w/[workspaceId]/studio'>) {
  const { workspaceId } = await params;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const [brand, shows] = await Promise.all([loadBrand(workspaceId), loadShows(workspaceId)]);
  const writer = can(role, 'post.draft');
  const niche = NICHES.find((n) => n.id === brand?.niche)?.label;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Slideshow Studio</h1>
          <p className="sub">Photo slideshows for {workspace.name}. Write them, edit them, download them, or put them on the calendar.</p>
        </div>
        {writer && <Link className="button" href={`/w/${workspaceId}/studio/new`}><Icon name="plus" /> New slideshow</Link>}
      </div>

      <div className="tiles">
        <Link className="tile" href={`/w/${workspaceId}/studio/brand`}>
          <span className="n">{brand?.product_name ? 'Ready' : 'Set up'}</span>
          <span className="l">{brand?.product_name || 'Brand brief'}</span>
        </Link>
        <Link className="tile" href={`/w/${workspaceId}/studio/formats`}>
          <span className="n">{FORMAT_LIBRARY.length}</span>
          <span className="l">Formats in the library</span>
        </Link>
        <div className="tile">
          <span className="n">{shows.length}</span>
          <span className="l">Slideshows here</span>
        </div>
        <div className="tile">
          <span className="n" style={{ fontSize: 22, paddingTop: 8 }}>{POLICY[brand?.image_policy ?? 'real_photos']}</span>
          <span className="l">{niche || 'Niche not set'}</span>
        </div>
      </div>
      <div className="row">
        <Link className="button secondary" href={`/w/${workspaceId}/studio/research`}>Research</Link>
        <Link className="button secondary" href={`/w/${workspaceId}/studio/keys`}>Model keys</Link>
      </div>

      {!brand && (
        <section className="card">
          <h2>Start with the brand</h2>
          <p>A name, what it is, how it should sound, and whether pictures must be real. A product address can fill the name and description.</p>
          {can(role, 'brand.edit') && <Link className="button" href={`/w/${workspaceId}/studio/brand`}>Set up {workspace.name}</Link>}
        </section>
      )}

      <section className="stack">
        <div className="card-head"><h2>Recent</h2></div>
        {shows.length === 0 ? (
          <div className="empty card">
            <strong>No slideshow yet</strong>
            <p>Pick a format and write the first one. It stays a draft until you put it on the calendar.</p>
          </div>
        ) : (
          <ul className="list">
            {shows.map((s) => (
              <li key={s.id}>
                <Link href={`/w/${workspaceId}/studio/${s.id}`}>
                  <span className="clip">
                    <strong>{s.title || s.format_name || 'Untitled'}</strong>
                    <span className="muted"> · {s.format_name} · {s.aspect}</span>
                  </span>
                  <span className={`chip ${s.post_id ? 'green' : 'grey'}`}>{s.post_id ? 'On the calendar' : 'Draft'}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
