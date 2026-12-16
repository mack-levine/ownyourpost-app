import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';
import { practiceMode } from '@/lib/dev/fixture-client';
import { Mark } from '../../ui/icons';
import { SiteFooter } from '../../site-footer';
import { approveApp, denyApp } from './actions';

export const metadata: Metadata = { title: 'Connect an app', robots: { index: false, follow: false } };

// Supabase Auth sends a person here when an app (Claude, ChatGPT and the like) asks to use Own Your Post for
// them (migration 0046, lib/oauth-token.ts). They pick one business, or all the businesses they run (migration
// 0062), and what the app may do there.

const PROBLEMS: Record<string, string> = {
  pick: 'Pick a business.',
  role: 'Only an owner or admin of a business can connect an app to it.',
  owner_only: 'A business you picked asks its owner to approve posts, so only its owner can connect an app to it. Pick one business you own.',
  too_many: 'A business you picked has 20 keys and connected apps. Revoke one in its Settings, API and webhooks first.',
  expired: 'This request has expired. Go back to the app and connect again.',
  failed: 'That did not work. Nothing changed. Try again.',
  failed_connect: 'That did not work, and the app was not connected.',
};

// What Supabase Auth's standard scopes would share with the app, in plain words.
const IDENTITY: Record<string, string> = { email: 'your email address', profile: 'your name and profile', phone: 'your phone number' };

interface Membership { role: string; workspaces: { id: string; name: string } | null }

export default async function ConsentPage({ searchParams }: PageProps<'/oauth/consent'>) {
  const { authorization_id: raw, problem } = await searchParams;
  const authorizationId = typeof raw === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(raw) ? raw : null;
  const { supabase, user } = await requireUser();

  const shell = (body: React.ReactNode) => (
    <div className="site">
      <main id="main" className="shell narrow">
        <span className="brand" style={{ padding: 0 }}><Mark size={32} /> Own Your Post</span>
        {body}
      </main>
      <SiteFooter />
    </div>
  );

  // Practice mode has no Supabase Auth behind it, so there is no request to answer.
  if (practiceMode()) return shell(<><h1>Connect an app</h1><p className="notice bad" role="alert">Connecting apps does not work in practice mode.</p></>);
  if (!authorizationId) return shell(<><h1>Connect an app</h1><p className="notice bad" role="alert">This link is missing its request. Go back to the app and connect again.</p></>);
  const shown = typeof problem === 'string' ? PROBLEMS[problem] : undefined;
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  // A request that was already answered (approved, then the connection failed) is used up: say what went wrong.
  if (error || !data) return shell(<><h1>Connect an app</h1><p className="notice bad" role="alert">{shown ? `${shown} Then go back to the app and connect again.` : PROBLEMS.expired}</p></>);
  if (!('authorization_id' in data)) {
    // Approved before, so Supabase Auth passes straight through. An approval whose connection is gone (another
    // admin revoked it) is withdrawn first, so if this is that app, its sign-in is refused at /mcp once and the
    // next try shows this page with the business picker. If either check fails, nothing is withdrawn and the
    // person is not sent back.
    const unchecked = shell(<><h1>Connect an app</h1><p className="notice bad" role="alert">We could not check this app&rsquo;s connection. Go back to the app and connect again.</p></>);
    const { data: grants, error: grantsError } = await supabase.auth.oauth.listGrants();
    if (grantsError || !grants) return unchecked;
    const clientIds = grants.map((g) => g.client.id);
    if (clientIds.length) {
      const { data: live, error: liveError } = await adminClient().from('api_keys').select('oauth_client_id')
        .eq('created_by', user.id).in('oauth_client_id', clientIds).is('revoked_at', null);
      if (liveError || !live) return unchecked;
      const connected = new Set(live.map((k) => k.oauth_client_id));
      for (const clientId of clientIds.filter((id) => !connected.has(id))) {
        const revoked = await supabase.auth.oauth.revokeGrant({ clientId }).catch(() => null);
        if (!revoked || revoked.error) return unchecked;
      }
    }
    redirect(data.redirect_url);
  }

  const { data: rows } = await supabase.from('memberships').select('role, workspaces(id, name)').eq('user_id', user.id).in('role', ['owner', 'admin']);
  const businesses = ((rows ?? []) as unknown as Membership[]).flatMap((m) => (m.workspaces ? [m.workspaces] : [])).sort((a, b) => a.name.localeCompare(b.name));
  const appName = data.client.name?.trim() || 'An app';
  let backTo = data.redirect_uri;
  try { backTo = new URL(data.redirect_uri).host; } catch { /* show it as given */ }
  const shares = [...new Set((data.scope ?? '').split(/\s+/).flatMap((s) => (IDENTITY[s] ? [IDENTITY[s]] : [])))];

  return shell(
    <>
      <h1>Connect {appName}?</h1>
      <p className="muted">
        {appName} wants to use Own Your Post for you, signed in as {user.email}. After you choose, you go back to <strong>{backTo}</strong>.
        If you did not just ask to connect an app there, choose Don&rsquo;t connect.
      </p>
      {shares.length > 0 && <p className="muted">It also asks to see {shares.join(', ')}.</p>}
      {shown && <p className="notice bad" role="alert">{shown}</p>}
      {businesses.length === 0 ? (
        <p className="notice bad" role="alert">{PROBLEMS.role}</p>
      ) : (
        <form action={approveApp.bind(null, authorizationId)} className="card">
          <fieldset>
            <legend><h2>Which business?</h2></legend>
            {businesses.length > 1 && (
              <label className="check">
                <input type="radio" name="business" value="all" defaultChecked required /> All my businesses ({businesses.map((b) => b.name).join(', ')})
              </label>
            )}
            {businesses.map((b) => (
              <label key={b.id} className="check">
                <input type="radio" name="business" value={b.id} defaultChecked={businesses.length === 1} required /> {b.name}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend><h2>What may it do?</h2></legend>
            <label className="check">
              <input type="radio" name="access" value="read" /> Read accounts and posts
            </label>
            <label className="check">
              <input type="radio" name="access" value="read_write" defaultChecked /> Read, save posts that wait for approval, and cancel posts that have not gone out
            </label>
          </fieldset>
          <p className="muted">
            It can never publish, approve, delete a post that went out, or disconnect an account. Each post it saves waits for a person
            here to approve it. Businesses you join later are not added. Turn it off any time under each business&rsquo;s Settings, API and webhooks.
          </p>
          <div className="row">
            <button type="submit">Connect</button>
          </div>
        </form>
      )}
      <form action={denyApp.bind(null, authorizationId)}>
        <button type="submit" className="secondary">Don&rsquo;t connect</button>
      </form>
    </>,
  );
}
