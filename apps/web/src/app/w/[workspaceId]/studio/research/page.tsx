import type { Metadata } from 'next';
import Link from 'next/link';
import { mineDemand, rankPosts, sampleResearch } from '@sentstamp/slideshow';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { loadBrand } from '@/lib/slideshow';
import { researchConfigured, runResearch } from '@/lib/studio-research';
import { remakeFoundPost, setResearchOptIn } from '../more-actions';

export const metadata: Metadata = { title: 'Research' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  research_on: { kind: 'ok', text: 'Research is on for this business.' },
  research_off: { kind: 'ok', text: 'Research is off. Nothing will be fetched.' },
  failed: { kind: 'bad', text: 'That did not save.' },
  thin: { kind: 'bad', text: 'That post had no caption to remake.' },
};

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

export default async function ResearchPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/research'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const brand = await loadBrand(workspaceId);
  const writer = can(role, 'post.draft');
  const owner = can(role, 'brand.edit');
  const opted = brand?.research_opt_in === true;
  const keywords = one(sp.keywords);
  const hashtags = one(sp.hashtags);
  const accounts = one(sp.accounts);
  const searching = !!(keywords || hashtags || accounts);
  const sample = () => {
    const posts = rankPosts(sampleResearch(brand?.niche || 'general'));
    return { posts, demand: mineDemand(posts.flatMap((p) => p.topComments)), source: 'sample' as const, note: 'Examples only. Set APIFY_TOKEN or TIKTOK_RESEARCH_TOKEN to search live public posts.' };
  };
  const bundle = !opted ? null : searching
    ? await runResearch(workspaceId, {
      niche: brand?.niche || 'general',
      keywords: keywords.split(',').map((s) => s.trim()).filter(Boolean),
      hashtags: hashtags.split(',').map((s) => s.trim()).filter(Boolean),
      accounts: accounts.split(',').map((s) => s.trim()).filter(Boolean),
      limit: 8,
    }, { allowSample: !researchConfigured() })
    : researchConfigured() ? null : sample();
  const notice = typeof sp.notice === 'string' ? NOTICES[sp.notice] : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>Research</h1>
          <p className="sub">Public photo posts for {workspace.name}, ranked by how fast they are still being watched and saved.</p>
        </div>
      </div>
      {notice && <p className={`notice ${notice.kind}`} role="status">{notice.text}</p>}

      <section className="card">
        <h2>Before you turn this on</h2>
        <p>
          Searching fetches public TikTok photo posts and Pinterest pins through a third-party service (or TikTok’s Research API, if this site has been granted it). Own Your Post does not log into those sites and does not store a password for them. Their terms, and the platforms’ terms, may not allow this kind of lookup. Turn it on only if you accept that risk for {workspace.name}. It stays off until you tick the box.
        </p>
        {owner ? (
          <form action={setResearchOptIn.bind(null, workspaceId)} className="stack">
            <label className="check">
              <input type="checkbox" name="research_opt_in" defaultChecked={opted} />
              I accept that risk. Allow research for this business.
            </label>
            <button type="submit" className="secondary">{opted ? 'Save' : 'Turn research on'}</button>
          </form>
        ) : <p className="muted">Only an owner or admin can turn research on.</p>}
      </section>

      {opted && (
        <>
          <form className="card" method="get">
            <h2>Search</h2>
            {bundle && <p className="notice warn">{bundle.note}{bundle.source === 'sample' ? ' These rows are examples, not live posts.' : ''}</p>}
            {!researchConfigured() && <p className="muted">Set APIFY_TOKEN for a live third-party search, or TIKTOK_RESEARCH_TOKEN if you have Research API access. Actor ids can be overridden with APIFY_TIKTOK_ACTOR and APIFY_PINTEREST_ACTOR.</p>}
            <div className="row">
              <label className="grow">Keywords<input name="keywords" defaultValue={keywords} placeholder="bedtime letter, mailbox" /></label>
              <label className="grow">Hashtags<input name="hashtags" defaultValue={hashtags} placeholder="screenfree" /></label>
              <label className="grow">Accounts<input name="accounts" defaultValue={accounts} placeholder="@handle" /></label>
            </div>
            <button type="submit">Search</button>
          </form>

          {bundle && bundle.demand.length > 0 && (
            <section className="card">
              <h2>Repeated asks</h2>
              <ul className="list">
                {bundle.demand.map((d) => (
                  <li key={d.theme} className="item">
                    <span><strong>‘{d.theme}’</strong> in {d.count} comments</span>
                    <span className="muted clip">{d.examples[0]}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {bundle && (
          <ul className="list">
            {bundle.posts.map((p) => (
              <li key={`${p.source}-${p.id}`} className="item" style={{ alignItems: 'stretch' }}>
                <div className="clip stack" style={{ gap: 4 }}>
                  <span className="row"><span className="chip">{p.source === 'pinterest' ? 'Pinterest' : 'TikTok'}</span><strong>@{p.author}</strong><span className="muted">{p.velocity.toLocaleString()} / day</span></span>
                  <p>{p.caption || 'No caption'}</p>
                  <span className="muted">{p.views.toLocaleString()} views · {p.likes.toLocaleString()} likes · {p.comments.toLocaleString()} comments · {p.saves.toLocaleString()} saves{p.slideCount ? ` · ${p.slideCount} slides` : ''}</span>
                </div>
                {writer && p.caption && (
                  <form action={remakeFoundPost.bind(null, workspaceId)} className="stack">
                    <input type="hidden" name="caption" value={p.caption} />
                    <input type="hidden" name="author" value={p.author} />
                    <input type="hidden" name="slides" value={String(p.slideCount ?? '')} />
                    {p.imageUrls.slice(0, 4).map((url) => <input key={url} type="hidden" name="image" value={url} />)}
                    <button type="submit" className="secondary sm">Remake for this brand</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          )}
        </>
      )}
    </>
  );
}
