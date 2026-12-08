import { MediaView, isVideo } from '@/app/ui/media-view';
import { Pf } from '@/app/ui/platform';
import { formatInZone } from '@/lib/status';
import { applyAllProposals, applyProposals, dismissProposals } from './actions';

export interface Proposal {
  assetId: string; url: string | null; mime: string; alt: string | null;
  posts: { id: string; at: string | null; caption: string; platforms: string[] }[];
}

/**
 * Photos and videos proposed for scheduled posts (migration 0029), each with the posts it belongs on and
 * one button that puts it on all of them. Where the business requires it, the person ticks that a parent
 * said yes for any child in it; nobody else can tick it for them.
 */
export function Proposals({ workspaceId, items, timezone, childConsent, mayApply }: {
  workspaceId: string; items: Proposal[]; timezone: string; childConsent: boolean; mayApply: boolean;
}) {
  if (!items.length) return null;
  return (
    <section className="card" aria-labelledby="proposals-title">
      <div className="card-head">
        <h2 id="proposals-title">Ready to put on scheduled posts</h2>
        <span className="muted">{items.length === 1 ? '1 item' : `${items.length} items`}</span>
      </div>
      <p className="muted">
        These are already scheduled inside each app. Putting them here only lets Own Your Post show the picture or video with each post;
        nothing changes in the apps.
      </p>
      {mayApply && items.length > 1 && (
        <form action={applyAllProposals.bind(null, workspaceId)} className="card flat stack" style={{ gap: 10 }}>
          {items.flatMap((it) => it.posts.map((p) => <input key={`${it.assetId}:${p.id}`} type="hidden" name="pair" value={`${it.assetId}:${p.id}`} />))}
          {childConsent && (
            <label className="check">
              <input type="checkbox" name="child_ok" required />
              No child appears or is heard in any of these, or a parent has said yes
            </label>
          )}
          <div className="row">
            <button type="submit">Put all {items.length} on their {items.reduce((n, it) => n + it.posts.length, 0)} posts</button>
            <span className="muted">Or do them one at a time below.</span>
          </div>
        </form>
      )}
      <ul className="proposals">
        {items.map((it) => {
          const word = isVideo(it.mime) ? 'video' : 'photo';
          return (
            <li key={it.assetId} className="proposal">
              <div className="proposal-media">
                {it.url ? <MediaView src={it.url} video={isVideo(it.mime)} controls={isVideo(it.mime)} alt={it.alt ?? `The ${word}`} /> : <span className="muted">Preview not available</span>}
              </div>
              <div className="stack" style={{ gap: 8, minWidth: 0 }}>
                {it.alt && <p className="small">{it.alt}</p>}
                <ul className="plain proposal-posts">
                  {it.posts.map((p) => (
                    <li key={p.id} className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <span className="pfs">{p.platforms.map((pl, i) => <Pf key={`${pl}${i}`} platform={pl} />)}</span>
                      <strong className="small" style={{ flex: 'none' }}>
                        {p.at ? formatInZone(p.at, timezone, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'No time'}
                      </strong>
                      <span className="muted clip clamp">{p.caption}</span>
                    </li>
                  ))}
                </ul>
                {mayApply ? (
                  <div className="row" style={{ alignItems: 'flex-start' }}>
                    <form action={applyProposals.bind(null, workspaceId, it.assetId)} className="stack" style={{ gap: 8 }}>
                      {it.posts.map((p) => <input key={p.id} type="hidden" name="post" value={p.id} />)}
                      {childConsent && (
                        <label className="check">
                          <input type="checkbox" name="child_ok" required />
                          {isVideo(it.mime) ? 'No child appears or is heard in this video, or a parent has said yes' : 'No child appears in this photo, or a parent has said yes'}
                        </label>
                      )}
                      <div className="row">
                        <button type="submit">
                          Put it on {it.posts.length === 1 ? 'this post' : `these ${it.posts.length} posts`}
                        </button>
                      </div>
                    </form>
                    <form action={dismissProposals.bind(null, workspaceId, it.assetId)} style={{ marginTop: childConsent ? 44 : 0 }}>
                      <button type="submit" className="ghost">Not these</button>
                    </form>
                  </div>
                ) : (
                  <p className="muted">An owner, admin or editor puts it on the posts.</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
