import type { Metadata } from 'next';
import Link from 'next/link';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { modelKeyStatus } from '@/lib/studio-keys';
import { removeModelKey, saveModelKey } from '../more-actions';
import { MintToken } from './mint';

export const metadata: Metadata = { title: 'Model keys' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  saved_key: { kind: 'ok', text: 'Key saved for this business. It is stored encrypted. The full key is not shown again.' },
  removed_key: { kind: 'ok', text: 'Key removed. This business falls back to the server key, if one is set.' },
  bad_key: { kind: 'bad', text: 'Paste the full key. Nothing was saved.' },
  not_ready: { kind: 'bad', text: 'This site has no encryption key yet, so a business key cannot be stored.' },
  failed: { kind: 'bad', text: 'That did not save.' },
};

const LABELS = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini' } as const;

export default async function KeysPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/keys'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const editor = can(role, 'brand.edit');
  const agent = can(role, 'api_keys.manage');
  const saved = await modelKeyStatus(workspaceId);
  const notice = typeof sp.notice === 'string' ? NOTICES[sp.notice] : undefined;
  const has = (p: string) => saved.find((s) => s.provider === p);

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>Model keys</h1>
          <p className="sub">A key saved here is used for this business only, ahead of any key on the server. The value is encrypted at rest and never written back to the page.</p>
        </div>
      </div>
      {notice && <p className={`notice ${notice.kind}`} role="status">{notice.text}</p>}
      {!editor && <p className="muted">Only an owner or admin can change keys.</p>}

      <div className="grid-auto">
        {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((provider) => {
          const row = has(provider);
          return (
            <section key={provider} className="card">
              <h2>{LABELS[provider]}</h2>
              <p className="muted">{row ? `Saved, ending in ${row.last4}.` : 'Using the server key, if one is set.'}</p>
              {editor && (
                <>
                  <form action={saveModelKey.bind(null, workspaceId)} className="stack">
                    <input type="hidden" name="provider" value={provider} />
                    <label>Key<input name="secret" type="password" autoComplete="off" required minLength={8} /></label>
                    <button type="submit" className="secondary">Save key</button>
                  </form>
                  {row && (
                    <form action={removeModelKey.bind(null, workspaceId)}>
                      <input type="hidden" name="provider" value={provider} />
                      <button type="submit" className="ghost sm">Remove</button>
                    </form>
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>

      <section className="card">
        <h2>Agent access</h2>
        <p className="muted">
          A token lets Claude Code or Codex call research, write, edit, export, and schedule for this business.
          Send it as <code>Authorization: Bearer</code> to <code>/api/mcp/studio</code>. The research tool still requires the research opt-in.
        </p>
        {agent ? <MintToken workspaceId={workspaceId} /> : <p className="muted">Only an owner or admin can create a token.</p>}
      </section>
    </>
  );
}
