import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/app/ui/icons';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { allowedOrigins, nativeUnavailable, repliesOn } from '@/lib/replies/service';
import { campaignsOf, connectionOf } from '@/lib/replies/store';
import { confirmIt, endIt, startConnection } from './actions';

export const metadata: Metadata = { title: 'Own Your Replies' };

const NOTICES: Record<string, { kind: 'ok' | 'warn'; text: string }> = {
  check: { kind: 'warn', text: 'Almost done. Check the brand and list below, then confirm.' },
  connected: { kind: 'ok', text: 'Connected. You can now add an offer to an Instagram post.' },
  ended: { kind: 'ok', text: 'Connection ended. Its offers are paused and their pages no longer take sign-ups.' },
  ended_here: { kind: 'warn', text: 'Ended here, but Own Your Email did not answer. End it there too: Own Your Replies, Connections, End.' },
};

export default async function RepliesSettings({ params, searchParams }: PageProps<'/w/[workspaceId]/settings/replies'>) {
  const { workspaceId } = await params;
  const { notice, problem } = await searchParams;
  const { role, workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const may = can(role, 'account.connect');
  const on = repliesOn(workspaceId);
  const [conn, offers] = on ? await Promise.all([connectionOf(workspaceId), campaignsOf(workspaceId, { limit: 10 })]) : [null, []];
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const origins = allowedOrigins();
  const live = offers.filter((o) => o.status === 'active').length;

  // First thing on the page until there is a connection; after that the connection comes first.
  const howItWorks = (
    <section>
      <h2>How it works</h2>
      <ol className="oyr-steps">
        <li>Connect this business to one brand and list in Own Your Email.</li>
        <li>On an Instagram post, add an offer: a short page with what you promised, and an optional email sign-up.</li>
        <li>Paste the offer’s link into the DM tool you already use, so people who comment get it.</li>
        <li>See who confirmed on the post’s page. People only join your list after they click the link in a confirmation email.</li>
      </ol>
    </section>
  );

  return (
    <div className="oyr oyr-page">
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/settings`}><Icon name="left" size={14} /> Settings</Link>
          <h1>Own Your Replies</h1>
          <p className="sub">Turn Instagram comments into email subscribers, with sign-ups kept in your own Own Your Email</p>
        </div>
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {typeof problem === 'string' && <p className="notice bad" role="alert">{problem.slice(0, 300)}</p>}

      {!on ? (
        <section className="card"><p className="muted">Own Your Replies is not switched on for this Own Your Post.</p></section>
      ) : (
        <>
          {!conn && howItWorks}
          <section className="card">
            <div className="card-head"><h2>Own Your Email</h2>{conn && <span className={`chip ${conn.status === 'active' ? 'green' : 'amber'}`}>{conn.status === 'active' ? 'Connected' : 'Waiting for you'}</span>}</div>
            {!conn && (
              <>
                <p>In Own Your Email, open <strong>Own Your Replies</strong>, press <strong>Connect Own Your Post</strong>, pick a list, and copy the code. Then paste it here. The code works once and lasts 15 minutes.</p>
                {!may && <p className="muted">Only an owner or admin can connect.</p>}
                <form action={startConnection.bind(null, workspaceId)} className="stack">
                  <fieldset disabled={!may} className="stack oyr-plain">
                    <label>
                      Own Your Email address
                      <input name="origin" required inputMode="url" autoComplete="off" defaultValue={origins[0] ?? ''} list="email-origins" placeholder="https://mail.yourshop.com" />
                      <datalist id="email-origins">{origins.map((o) => <option key={o} value={o} />)}</datalist>
                    </label>
                    <label>
                      Connection code
                      <input name="code" required autoComplete="off" spellCheck={false} placeholder="oyrp_…" />
                    </label>
                  </fieldset>
                  {may && <div className="row"><button type="submit">Continue</button></div>}
                </form>
              </>
            )}
            {conn && (
              <>
                <dl className="kv">
                  <dt>Brand</dt><dd><strong>{conn.email_brand_name}</strong></dd>
                  <dt>List new subscribers join</dt><dd><strong>{conn.email_list_name}</strong></dd>
                  <dt>Own Your Email</dt><dd>{conn.email_origin}</dd>
                  <dt>Business here</dt><dd>{workspace.name}</dd>
                </dl>
                {conn.status === 'pending' ? (
                  <>
                    <p>Is this the right brand and list for <strong>{workspace.name}</strong>? Nothing is shared until you confirm.</p>
                    <div className="row">
                      <form action={confirmIt.bind(null, workspaceId, conn.id)}><button type="submit" disabled={!may}>Yes, connect</button></form>
                      <form action={endIt.bind(null, workspaceId, conn.id)}><button type="submit" className="secondary" disabled={!may}>No, cancel</button></form>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="muted">Own Your Post keeps the offer link and totals only. Email addresses, consent records and the list stay in Own Your Email.</p>
                    {may && (
                      <form action={endIt.bind(null, workspaceId, conn.id)} className="row">
                        <ConfirmSubmit label="End connection" danger question={live ? `End it? ${live} live offer${live === 1 ? '' : 's'} will stop taking sign-ups.` : 'End the connection?'} confirmLabel="End connection" />
                      </form>
                    )}
                  </>
                )}
              </>
            )}
          </section>

          {conn && howItWorks}

          <section className="card">
            <div className="card-head"><h2>Automatic replies on Instagram</h2><span className="chip grey">Off</span></div>
            <p className="muted">{nativeUnavailable() ?? 'Available. Turn it on per post, after approving the exact reply.'}</p>
          </section>
        </>
      )}
    </div>
  );
}
