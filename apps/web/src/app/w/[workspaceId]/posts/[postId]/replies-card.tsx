// The Replies card on a post's page: the offer on each Instagram destination, its link, and who confirmed
// (docs/replies.md). Totals come from Own Your Email; when it can't be reached the last totals stay, with their age.
import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { CopyText, OfferFields } from '@/app/ui/offer-fields';
import { formatInZone } from '@/lib/status';
import { can, type Role } from '@/lib/permissions';
import { refresh, repliesOn, suggestions } from '@/lib/replies/service';
import { campaignsOf, connectionOf, instagramDestinations, type Campaign } from '@/lib/replies/store';
import { changeOffer, getLink, refreshOffer, saveOffer } from './replies-actions';

const NOTICES: Record<string, string> = {
  linked: 'Offer saved. Its link is ready: paste it into your DM tool.',
  refreshed: 'Totals updated.',
  paused: 'Paused. The page still shows the offer, but sign-up is closed.',
  active: 'Taking sign-ups again.',
  archived: 'Offer ended. The page now says it has ended.',
};

const STATUS: Record<Campaign['status'], [string, string]> = {
  draft: ['amber', 'Link not ready'], active: ['green', 'Live'], paused: ['amber', 'Paused'], archived: ['grey', 'Ended'],
};

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

export async function RepliesCard({ workspaceId, postId, business, role, tz, notice, problem }: {
  workspaceId: string; postId: string; business: string; role: Role; tz: string; notice?: string; problem?: string;
}) {
  if (!repliesOn(workspaceId)) return null;
  const destinations = await instagramDestinations(workspaceId, postId);
  if (!destinations.length) return null;
  const [conn, all] = await Promise.all([connectionOf(workspaceId), campaignsOf(workspaceId, { limit: 50 })]);
  const editor = can(role, 'post.draft');
  // Totals refresh when the page opens, at most once a minute per offer.
  const mine = await Promise.all(all.filter((c) => destinations.some((d) => d.target_id === c.target_id) && c.status !== 'draft' && c.status !== 'archived').map((c) => refresh(workspaceId, c)));
  const current = (targetId: string) => mine.find((c) => c.target_id === targetId) ?? all.find((c) => c.target_id === targetId && c.status !== 'archived');
  const others = all.filter((c) => c.summary && !destinations.some((d) => d.target_id === c.target_id)).slice(0, 4);

  return (
    <section className="card oyr" id="replies" aria-labelledby="replies-title">
      <div className="card-head"><h2 id="replies-title">Replies</h2><span className="muted">Comment to email</span></div>
      {notice && NOTICES[notice] && <p className="notice ok" role="status">{NOTICES[notice]}</p>}
      {problem && <p className="notice bad" role="alert">{problem.slice(0, 400)}</p>}
      {!conn || conn.status !== 'active' ? (
        <p>
          Turn comments on this post into email subscribers. First connect {business} to Own Your Email.{' '}
          <Link href={`/w/${workspaceId}/settings/replies`}>Connect Own Your Email</Link>
        </p>
      ) : destinations.map((d) => {
        const c = current(d.target_id);
        const label = destinations.length > 1 ? <p className="muted">@{d.handle}</p> : null;
        if (!c) {
          return (
            <div key={d.target_id} className="stack">
              {label}
              <p className="muted">No offer yet. People who comment get a link to a page with what you promised, and can sign up for {conn.email_list_name} if they want.</p>
              {editor ? (
                <details>
                  <summary>Add an offer</summary>
                  <form action={saveOffer.bind(null, workspaceId, postId, d.target_id)} className="stack" style={{ marginTop: 10 }}>
                    <OfferFields business={business} />
                    <div className="row"><button type="submit">Save and get the link</button></div>
                  </form>
                </details>
              ) : <p className="muted">An editor can add one.</p>}
            </div>
          );
        }
        const [tone, words] = STATUS[c.status];
        const s = c.summary;
        const sug = suggestions(c.offer.word ?? 'MENU', c.offer_url);
        const stale = c.summary_error || (c.summary_as_of && Date.now() - new Date(c.summary_as_of).getTime() > 6 * 3600e3);
        return (
          <div key={d.target_id} className="stack">
            {label}
            <div className="oyr-offer"><span className={`chip ${tone}`}>{words}</span><h3>{c.offer.title}</h3><span className="muted">Link mode: your DM tool sends it</span></div>
            {c.offer_url && c.provisioned_revision === c.revision ? (
              <>
                <div className="linkbox" role="group" aria-label="Offer link">{c.offer_url}</div>
                <div className="row">
                  <CopyText text={c.offer_url} label="Copy link" main />
                  <CopyText text={sug.reply} label="Copy suggested reply" />
                  <a className="button secondary sm" href={`${c.offer_url}?preview=1`} target="_blank" rel="noopener noreferrer">Preview</a>
                </div>
              </>
            ) : (
              editor && <form action={getLink.bind(null, workspaceId, postId, c.id)}><button type="submit" className="sm">Get the link</button></form>
            )}

            <div className="stats" aria-label="Sign-ups from this offer">
              <div><span>New confirmed</span><strong>{s ? s.new_confirmed : '–'}</strong></div>
              <div><span>Already subscribed</span><strong>{s ? s.returning_confirmed : '–'}</strong></div>
              <div><span>Waiting to confirm</span><strong>{s ? s.waiting_for_confirmation : '–'}</strong></div>
              <div><span>New, still subscribed</span><strong>{s ? s.new_still_subscribed : '–'}</strong></div>
            </div>
            <p className="muted">
              {s ? <>From Own Your Email, as of {c.summary_as_of ? formatInZone(c.summary_as_of, tz) : 'unknown'}. Checked {ago(c.summary_checked_at)}.</> : 'No totals yet.'}
              {' '}Only people who clicked the confirmation link count. Own Your Post doesn’t see comments or DMs in link mode, so it can’t count those.
            </p>
            {stale && <p className="notice warn">{c.summary_error ? `Couldn’t update: ${c.summary_error}` : 'These totals are more than six hours old.'} The numbers above are the last ones read.</p>}

            <div className="row">
              <form action={refreshOffer.bind(null, workspaceId, postId, c.id)}><button type="submit" className="secondary sm">Refresh</button></form>
              {editor && c.status === 'active' && (
                <form action={changeOffer.bind(null, workspaceId, postId, c.id, 'paused')}><button type="submit" className="secondary sm">Pause sign-ups</button></form>
              )}
              {editor && c.status === 'paused' && (
                <form action={changeOffer.bind(null, workspaceId, postId, c.id, 'active')}><button type="submit" className="secondary sm">Resume</button></form>
              )}
              {editor && (
                <form action={changeOffer.bind(null, workspaceId, postId, c.id, 'archived')}>
                  <ConfirmSubmit small label="End offer" question="End it? The page will say the offer has ended. This can’t be undone; you can add a new offer after." confirmLabel="End offer" />
                </form>
              )}
            </div>
            {editor && c.status !== 'archived' && (
              <details>
                <summary>Change the offer</summary>
                <p className="notice warn" style={{ marginTop: 8 }}>Changing it makes a new link. Paste the new link into your DM tool; the old page stops taking sign-ups.</p>
                <form action={saveOffer.bind(null, workspaceId, postId, d.target_id)} className="stack">
                  <OfferFields business={business} defaults={{ ...c.offer, word: c.offer.word ?? 'MENU' }} />
                  <div className="row"><button type="submit">Save changes</button></div>
                </form>
              </details>
            )}
          </div>
        );
      })}

      {others.length > 0 && (
        <details>
          <summary>Recent offers in {business}</summary>
          <div className="table-wrap" style={{ marginTop: 8 }}><table className="table">
            <thead><tr><th>Offer</th><th className="r">New</th><th className="r">Already</th><th className="r">Waiting</th></tr></thead>
            <tbody>
              {others.map((o) => (
                <tr key={o.id}><td>{o.offer.title}</td><td className="r num">{o.summary!.new_confirmed}</td><td className="r num">{o.summary!.returning_confirmed}</td><td className="r num">{o.summary!.waiting_for_confirmation}</td></tr>
              ))}
            </tbody>
          </table></div>
          <p className="muted">Totals as last read from Own Your Email.</p>
        </details>
      )}
    </section>
  );
}
