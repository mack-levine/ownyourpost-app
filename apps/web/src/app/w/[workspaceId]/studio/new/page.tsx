import type { Metadata } from 'next';
import Link from 'next/link';
import { CATALOG_NICHES, FORMAT_LIBRARY } from '@sentstamp/slideshow';
import { requireWorkspaceAction } from '@/lib/auth';
import { userClient } from '@/lib/supabase/server';
import { loadBrand } from '@/lib/slideshow';
import { generateSlideshow } from '../actions';

export const metadata: Metadata = { title: 'New slideshow' };

export default async function NewSlideshowPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/new'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  await requireWorkspaceAction(workspaceId, 'post.draft');
  const brand = await loadBrand(workspaceId);
  const { data: mine } = await (await userClient()).from('slideshow_formats').select('id, name, niche').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(20);
  const picked = typeof sp.format === 'string' ? sp.format : '';
  const preferred = brand?.niche && FORMAT_LIBRARY.some((f) => f.niche === brand.niche) ? brand.niche : 'general';

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>New slideshow</h1>
          <p className="sub">{brand?.product_name ? `Writing as ${brand.product_name}.` : 'Set a brand brief first if you want the words to sound like the business.'} Missing facts are left out, not invented.</p>
        </div>
      </div>
      {sp.notice === 'format' && <p className="notice bad" role="alert">Pick a format.</p>}
      {sp.notice === 'failed' && <p className="notice bad" role="alert">That did not start. Try again.</p>}
      {!brand && <p className="notice warn">No brand brief yet. The slides will be generic until you <Link href={`/w/${workspaceId}/studio/brand`}>add one</Link>.</p>}

      <form action={generateSlideshow.bind(null, workspaceId)} className="card">
        <label>Format
          <select name="format" defaultValue={picked || FORMAT_LIBRARY.find((f) => f.niche === preferred)?.id} required>
            {(mine ?? []).length > 0 && <optgroup label="Yours">{(mine ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</optgroup>}
            {CATALOG_NICHES.map((n) => (
              <optgroup key={n.id} label={n.label}>
                {FORMAT_LIBRARY.filter((f) => f.niche === n.id).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label>Shape
          <select name="aspect" defaultValue="9:16">
            <option value="9:16">9:16, TikTok and Reels</option>
            <option value="4:5">4:5, feed</option>
          </select>
        </label>
        <label>An angle, if you have one<textarea name="angle" rows={3} maxLength={280} placeholder="Sunday night, the letter is about a lost stamp. Do not mention a child." /></label>
        <button type="submit">Write the slides</button>
      </form>
    </>
  );
}
