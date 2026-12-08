import type { Metadata } from 'next';
import Link from 'next/link';
import { CATALOG_NICHES } from '@sentstamp/slideshow';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { loadBrand } from '@/lib/slideshow';
import { importBrandUrl, saveBrand } from '../actions';

export const metadata: Metadata = { title: 'Brand brief' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  saved: { kind: 'ok', text: 'Brand brief saved.' },
  imported: { kind: 'ok', text: 'Read the page and filled the name and description. Check them, then save.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed.' },
};

export default async function BrandPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/brand'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const brand = await loadBrand(workspaceId);
  const editable = can(role, 'brand.edit');
  const notice = typeof sp.notice === 'string' ? NOTICES[sp.notice] : undefined;
  const why = typeof sp.why === 'string' ? sp.why : '';

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>Brand brief</h1>
          <p className="sub">{workspace.name}. The writer only uses what you put here.</p>
        </div>
      </div>
      {notice && <p className={`notice ${notice.kind}`} role="status">{notice.text}</p>}
      {sp.notice === 'import_failed' && <p className="notice bad" role="alert">{why || 'That page could not be read.'}</p>}

      <div className="grid-2">
        <form action={saveBrand.bind(null, workspaceId)} className="card">
          <h2>Product</h2>
          <fieldset disabled={!editable} className="stack">
            <label>Name<input name="product_name" defaultValue={brand?.product_name ?? ''} maxLength={120} required /></label>
            <label>What it is<textarea name="description" rows={4} defaultValue={brand?.description ?? ''} maxLength={2000} placeholder="One true paragraph. No claims you would not say out loud." /></label>
            <label>Voice<textarea name="voice" rows={3} defaultValue={brand?.voice ?? ''} maxLength={800} placeholder="Short sentences. Warm. Specific." /></label>
            <label>Who it is for<input name="audience" defaultValue={brand?.audience ?? ''} maxLength={300} /></label>
            <label>Niche
              <select name="niche" defaultValue={brand?.niche || 'general'}>
                {CATALOG_NICHES.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
              </select>
            </label>
            <label>Picture keywords<input name="keywords" defaultValue={(brand?.image_keywords ?? []).join(', ')} placeholder="mailbox, letter, paper" /></label>
            <label>Phrases to avoid, beyond the built-in list<input name="extra_banned" defaultValue={(brand?.extra_banned ?? []).join(', ')} /></label>
          </fieldset>

          <h2>How it is named</h2>
          <fieldset disabled={!editable} className="stack">
            {[
              ['caption', 'Only the caption names it'],
              ['none', 'Do not name it'],
              ['end_slide', 'The last slide names it'],
              ['both', 'The last slide and the caption'],
            ].map(([value, label]) => (
              <label key={value} className="check">
                <input type="radio" name="plug_mode" value={value} defaultChecked={(brand?.plug_mode ?? 'caption') === value} /> {label}
              </label>
            ))}
          </fieldset>

          <h2>Pictures</h2>
          <fieldset disabled={!editable} className="stack">
            {[
              ['real_photos', 'Real photos only', 'Uploads and licensed stock. No generated pictures.'],
              ['illustrated', 'Illustrated', 'Drawings and generated illustrations. No stock photos of real places.'],
              ['generated_ok', 'Generated pictures allowed', 'Stock, uploads, or generated pictures. You still choose any label.'],
            ].map(([value, label, hint]) => (
              <label key={value} className="check" style={{ alignItems: 'flex-start' }}>
                <input type="radio" name="image_policy" value={value} defaultChecked={(brand?.image_policy ?? 'real_photos') === value} />
                <span>{label}<span className="hint"> {hint}</span></span>
              </label>
            ))}
            <label className="check" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" name="shows_children" defaultChecked={brand?.shows_children === true} />
              <span>Pictures may include a child, and consent is already on file.<span className="hint"> Leave this off for Pine Hill Pottery. Children do not appear unless a parent’s yes is recorded.</span></span>
            </label>
          </fieldset>
          {editable && <button type="submit">Save brief</button>}
        </form>

        <form action={importBrandUrl.bind(null, workspaceId)} className="card">
          <h2>Read a page</h2>
          <p className="muted">Paste the product’s own site. The name, description and picture address are filled in for you to check. Social sites are refused.</p>
          <label>Address<input name="product_url" type="url" defaultValue={brand?.product_url ?? ''} placeholder="https://" required /></label>
          {editable ? <button type="submit" className="secondary">Read this page</button> : <p className="muted">Only an owner or admin edits the brief.</p>}
        </form>
      </div>
    </>
  );
}
