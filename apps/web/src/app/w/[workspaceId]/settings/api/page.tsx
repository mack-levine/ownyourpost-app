import type { Metadata } from 'next';
import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { adminClient } from '@/lib/supabase/admin';
import { enableWebhook, redeliverWebhook, removeWebhook, revokeApiKey, testWebhook } from './actions';
import { NewKeyForm, NewWebhookForm } from './show-once';

export const metadata: Metadata = { title: 'API and webhooks' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  revoked: { kind: 'ok', text: 'Key revoked. Anything using it stops working now.' },
  revoked_app_other: { kind: 'ok', text: 'Revoked. The app stops working now. If it is connected again, Own Your Post asks which business to share.' },
  removed: { kind: 'ok', text: 'Address removed. Nothing more is sent to it.' },
  enabled: { kind: 'ok', text: 'Turned back on. Events that were waiting are sent within a minute.' },
  test: { kind: 'ok', text: 'A test event is on its way. It is sent within a minute; check the list below.' },
  redeliver: { kind: 'ok', text: 'It will be sent again within a minute.' },
  failed: { kind: 'bad', text: 'That did not work. Nothing changed. Try again.' },
  owner_only: { kind: 'bad', text: 'This business asks its owner to approve posts, so only the owner can turn an address back on.' },
};

interface KeyRow { id: string; label: string; prefix: string; scope: string; created_at: string; last_used_at: string | null; oauth_client_id: string | null }
interface EndpointRow { id: string; url: string; events: string[]; created_at: string; disabled_at: string | null; disabled_reason: string | null }
interface DeliveryRow { id: string; endpoint_id: string; event: string; status: string; attempts: number; last_status: number | null; last_error: string | null; created_at: string; delivered_at: string | null }

const DELIVERY_STATUS: Record<string, string> = { pending: 'Waiting to send', delivered: 'Delivered', gave_up: 'Gave up' };

export default async function ApiSettingsPage({ params, searchParams }: PageProps<'/w/[workspaceId]/settings/api'>) {
  const { workspaceId } = await params;
  const { notice } = await searchParams;
  const { role, workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const when = (at: string) => new Intl.DateTimeFormat('en-US', { timeZone: workspace.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(at));

  const head = (
    <div className="page-head">
      <div>
        <Link className="crumb" href={`/w/${workspaceId}/settings`}>Settings</Link>
        <h1>API and webhooks</h1>
        <p className="sub">Let your own tools read this business&rsquo;s posts, propose new ones, and hear when something happens.</p>
      </div>
      <Link className="button secondary" href={`/w/${workspaceId}/settings/api/docs`}>How to use the API</Link>
    </div>
  );
  if (!can(role, 'api_keys.manage') || !can(role, 'webhooks.manage')) {
    return <>{head}<p className="muted">Only an owner or admin can see and make keys and webhook addresses.</p></>;
  }

  // Service-only tables (migration 0042): read with the service role after the role check above, for this business only.
  const db = adminClient();
  const [{ data: keys, error: keyError }, { data: endpoints, error: endpointError }] = await Promise.all([
    db.from('api_keys').select('id, label, prefix, scope, created_at, last_used_at, oauth_client_id').eq('workspace_id', workspaceId).is('revoked_at', null).order('created_at'),
    db.from('webhook_endpoints').select('id, url, events, created_at, disabled_at, disabled_reason').eq('workspace_id', workspaceId).is('removed_at', null).order('created_at'),
  ]);
  const endpointIds = ((endpoints ?? []) as EndpointRow[]).map((e) => e.id);
  const { data: deliveries } = endpointIds.length
    ? await db.from('webhook_deliveries').select('id, endpoint_id, event, status, attempts, last_status, last_error, created_at, delivered_at')
      .in('endpoint_id', endpointIds).order('created_at', { ascending: false }).limit(60)
    : { data: [] as DeliveryRow[] };
  const recent = (endpointId: string) => ((deliveries ?? []) as DeliveryRow[]).filter((d) => d.endpoint_id === endpointId).slice(0, 10);

  return (
    <>
      {head}
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}

      <section className="card">
        <h2>API keys and connected apps</h2>
        <p className="muted">
          A key works for {workspace.name} only. A post made with a key always waits for someone here to approve it, and a key can
          never approve, delete a post that went out, or disconnect an account. Each key may make 120 calls a minute.
        </p>
        {keyError ? <p className="notice bad" role="alert">The keys could not be loaded. Refresh to try again.</p> : (keys ?? []).length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Name</th><th scope="col">Starts with</th><th scope="col">May</th><th scope="col">Last used</th><th scope="col"><span className="muted">Revoke</span></th></tr></thead>
              <tbody>
                {((keys ?? []) as KeyRow[]).map((k) => (
                  <tr key={k.id}>
                    <td>{k.label}</td>
                    <td>{k.oauth_client_id ? 'Connected app' : <code>{k.prefix}&hellip;</code>}</td>
                    <td>{k.scope === 'read_write' ? 'Read and write' : 'Read only'}</td>
                    <td>{k.last_used_at ? when(k.last_used_at) : <span className="muted">Never</span>}</td>
                    <td>
                      <form action={revokeApiKey.bind(null, workspaceId, k.id)}>
                        <ConfirmSubmit label="Revoke" confirmLabel="Yes, revoke" keepLabel="Keep" small danger
                          question={`Revoke “${k.label}”? Anything using it stops working at once. This can’t be undone; you can make a new key.`} />
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">No keys yet.</p>}
        <h3>Make a key</h3>
        <NewKeyForm workspaceId={workspaceId} />
      </section>

      <section className="card">
        <h2>Webhooks</h2>
        <p className="muted">
          Own Your Post sends a signed request to your address when one of the events you pick happens. A failed request is tried again
          for about two days. An address that keeps failing for more than a day is turned off, and you get an alert.
        </p>
        {endpointError ? <p className="notice bad" role="alert">The addresses could not be loaded. Refresh to try again.</p> : null}
        {((endpoints ?? []) as EndpointRow[]).map((e) => (
          <div key={e.id} className="card" style={{ marginTop: 12 }}>
            <p><code style={{ wordBreak: 'break-all' }}>{e.url}</code></p>
            <p className="muted">{e.events.join(', ')}</p>
            {e.disabled_at && <p className="notice warn" role="status">Turned off {when(e.disabled_at)}. {e.disabled_reason}</p>}
            <div className="row">
              {e.disabled_at
                ? <form action={enableWebhook.bind(null, workspaceId, e.id)}><button type="submit" className="secondary sm">Turn back on</button></form>
                : <form action={testWebhook.bind(null, workspaceId, e.id)}><button type="submit" className="secondary sm">Send a test event</button></form>}
              <form action={removeWebhook.bind(null, workspaceId, e.id)}>
                <ConfirmSubmit label="Remove" confirmLabel="Yes, remove" keepLabel="Keep" small
                  question="Remove this address? Nothing more is sent to it, including events still waiting." />
              </form>
            </div>
            {recent(e.id).length > 0 ? (
              <div className="table-wrap">
                <table>
                  <caption className="muted" style={{ textAlign: 'left' }}>Last {recent(e.id).length} events</caption>
                  <thead><tr><th scope="col">Event</th><th scope="col">Made</th><th scope="col">Result</th><th scope="col">Tries</th><th scope="col"><span className="muted">Send again</span></th></tr></thead>
                  <tbody>
                    {recent(e.id).map((d) => (
                      <tr key={d.id}>
                        <td><code>{d.event}</code></td>
                        <td>{when(d.created_at)}</td>
                        <td>{DELIVERY_STATUS[d.status] ?? d.status}{d.status !== 'delivered' && d.last_error ? <span className="muted"> · {d.last_error}</span> : null}</td>
                        <td>{d.attempts}</td>
                        <td>{d.status === 'gave_up' && (
                          <form action={redeliverWebhook.bind(null, workspaceId, d.id)}><button type="submit" className="ghost sm">Send again</button></form>
                        )}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted">Nothing sent yet.</p>}
          </div>
        ))}
        {!endpointError && !(endpoints ?? []).length && <p className="muted">No addresses yet.</p>}
        <h3>Add an address</h3>
        <NewWebhookForm workspaceId={workspaceId} />
      </section>
    </>
  );
}
