import type { Metadata } from 'next';
import Link from 'next/link';
import { requireWorkspaceAction } from '@/lib/auth';
import { EVENT_HELP, WEBHOOK_EVENTS } from '@/lib/webhook-events';

export const metadata: Metadata = { title: 'API guide' };

// The short guide for people writing their own tools. The full version is docs/api.md in the repository.
const CALLS: [string, string, string][] = [
  ['GET /api/v1/accounts', 'Read', 'This business’s accounts, and whether each needs connecting again.'],
  ['GET /api/v1/posts?from=&to=', 'Read', 'Posts in a window of up to 93 days. Default: 7 days back to 30 ahead.'],
  ['GET /api/v1/posts/{id}', 'Read', 'One post, with each account’s status and its live link once it is up.'],
  ['POST /api/v1/posts', 'Write', 'A draft (no time) or a post with a time, which waits for approval here.'],
  ['POST /api/v1/posts/{id}/cancel', 'Write', 'Cancels what is still waiting. What went out stays.'],
  ['POST /api/v1/media?alt=', 'Write', 'One JPEG or PNG as the body, up to 4,000,000 bytes.'],
];

export default async function ApiDocsPage({ params }: PageProps<'/w/[workspaceId]/settings/api/docs'>) {
  const { workspaceId } = await params;
  await requireWorkspaceAction(workspaceId, 'workspace.read');
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/settings/api`}>API and webhooks</Link>
          <h1>How to use the API</h1>
          <p className="sub">Version 1. Every call sends the key as <code>Authorization: Bearer sst_…</code></p>
        </div>
      </div>

      <section className="card">
        <h2>Calls</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Call</th><th scope="col">Key</th><th scope="col">What it does</th></tr></thead>
            <tbody>{CALLS.map(([call, scope, what]) => <tr key={call}><td><code>{call}</code></td><td>{scope}</td><td>{what}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="muted">Times are ISO 8601 with a zone, such as <code>2026-12-05T09:00:00-05:00</code>. Answers are in UTC.</p>
        <h3>Make a post</h3>
        <pre style={{ overflowX: 'auto', maxWidth: '100%' }}><code>{`POST /api/v1/posts
{
  "caption": "December boxes ship Friday.",
  "scheduledAt": "2026-12-05T09:00:00-05:00",
  "accounts": [{ "id": "<account id>" }, { "id": "<account id>", "caption": "Own wording for this one" }],
  "media": ["<media id from POST /api/v1/media>"]
}`}</code></pre>
        <p className="muted">
          A key never approves, never agrees to TikTok’s terms, never confirms child consent for a photo, and cannot delete a post that
          went out or disconnect an account. The business’s own rules, such as platforms it never posts to, apply as in the app.
        </p>
        <h3>Limits and errors</h3>
        <p className="muted">
          120 calls a minute per key, 30 of them changes; over that the answer is 429 with <code>Retry-After</code>. Errors are
          JSON: <code>{`{"error": {"code", "message"}}`}</code>.
        </p>
      </section>

      <section className="card">
        <h2>Webhooks</h2>
        <ul className="plain">{WEBHOOK_EVENTS.map((e) => <li key={e}><code>{e}</code>: {EVENT_HELP[e]}</li>)}</ul>
        <p className="muted">
          Each request carries <code>OwnYourPost-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>, where the hex is the HMAC-SHA256
          of <code>&lt;t&gt;.&lt;raw body&gt;</code> keyed with the address’s signing secret. Compare it in constant time and refuse a time more than
          five minutes old. The body’s <code>id</code> stays the same on every retry, so you can skip one you already have.
        </p>
        <p className="muted">
          Answer with a 2xx within 10 seconds. Otherwise it is tried again after 1, 5 and 30 minutes, then 2, 6, 12 and 24 hours.
          The address must be https and on the public internet.
        </p>
      </section>
    </>
  );
}
