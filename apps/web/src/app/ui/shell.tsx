import Link from 'next/link';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { requireUser } from '@/lib/auth';
import { practiceMode } from '@/lib/dev/fixture-client';
import { can, isRole, type Role } from '@/lib/permissions';
import { adminClient } from '@/lib/supabase/admin';
import { signOut } from '../login/actions';
import { Icon, Mark } from './icons';
import { businessColor, colorForPlace } from './platform';
import { BusinessSwitcher, NavLinks, Shortcuts, TabBar, type NavItem } from './shell-nav';

/** Target states where the next move is a person's. Pending approvals count for people who can approve. */
const NEEDS = ['awaiting_owner', 'failed', 'at_risk'];

export interface ShellBusiness { id: string; name: string; timezone: string; role: Role; needs: number; color: string }

/** The businesses the signed-in person belongs to, each with how many posts are waiting on someone. */
export const loadBusinesses = cache(async (): Promise<{ email: string; businesses: ShellBusiness[]; failed: boolean }> => {
  const { supabase, user } = await requireUser();
  const [{ data: memberships, error: membersError }, { data: waiting, error: waitingError }] = await Promise.all([
    supabase.from('memberships').select('role, workspaces(id, name, timezone)').eq('user_id', user.id).neq('role', 'client_viewer'),
    // Row-level security limits this to the businesses this person belongs to.
    supabase.from('post_targets').select('status, posts!inner(workspace_id, deleted_at)').in('status', [...NEEDS, 'pending_approval']).limit(5000),
  ]);
  const roles = new Map<string, Role>();
  const businesses: ShellBusiness[] = [];
  for (const m of memberships ?? []) {
    const ws = (Array.isArray(m.workspaces) ? m.workspaces[0] : m.workspaces) as { id: string; name: string; timezone: string } | null;
    if (!ws || !isRole(m.role)) continue;
    roles.set(ws.id, m.role);
    businesses.push({ id: ws.id, name: ws.name, timezone: ws.timezone, role: m.role, needs: 0, color: businessColor(ws.id) });
  }
  // A business's color comes from its place among its organization's businesses (migration 0022), so it
  // is the same for every teammate. Asked only about businesses this person belongs to, read above under
  // row security. If the answer does not come, each keeps the fallback color worked out from its id.
  if (businesses.length) {
    const { data: places } = await adminClient().rpc('workspace_order', { p_ids: businesses.map((b) => b.id) });
    const placeOf = new Map((Array.isArray(places) ? (places as { id: string; place: number }[]) : []).map((p) => [p.id, p.place]));
    for (const b of businesses) {
      const place = placeOf.get(b.id);
      if (typeof place === 'number') b.color = colorForPlace(place);
    }
  }
  for (const t of (waiting ?? []) as unknown as { status: string; posts: { workspace_id: string; deleted_at: string | null } | { workspace_id: string; deleted_at: string | null }[] }[]) {
    const p = Array.isArray(t.posts) ? t.posts[0] : t.posts;
    const b = p && !p.deleted_at ? businesses.find((x) => x.id === p.workspace_id) : undefined;
    if (!b) continue;
    if (t.status === 'pending_approval' && !can(roles.get(b.id)!, 'post.approve')) continue;
    b.needs++;
  }
  businesses.sort((a, b) => a.name.localeCompare(b.name));
  return { email: user.email ?? '', businesses, failed: !!membersError || !!waitingError };
});

/** The frame around every signed-in page: sidebar on a computer, top and bottom bars on a phone. */
export async function AppShell({ currentId, children }: { currentId?: string; children: React.ReactNode }) {
  const { email, businesses, failed } = await loadBusinesses();
  const current = businesses.find((b) => b.id === currentId);
  const base = current ? `/w/${current.id}` : null;
  const writer = current ? can(current.role, 'post.draft') : false;
  const firstWritable = businesses.find((b) => can(b.role, 'post.draft'));
  const newHref = base && writer ? `${base}/posts/new` : !current && businesses.length === 1 && firstWritable ? `/w/${firstWritable.id}/posts/new` : null;

  const home: NavItem = { href: '/', label: 'All businesses', icon: 'home', exact: true, count: businesses.reduce((n, b) => n + b.needs, 0) };
  const linkAccounts: NavItem = { href: '/link', label: 'Link accounts', icon: 'link' };
  const section: NavItem[] = base ? [
    { href: `${base}/posts`, label: 'Calendar', icon: 'calendar' },
    { href: `${base}/media`, label: 'Library', icon: 'image' },
    { href: `${base}/studio`, label: 'Slideshows', icon: 'slides' },
    { href: `${base}/rss`, label: 'RSS feeds', icon: 'rss' },
    { href: `${base}/results`, label: 'Results', icon: 'chart' },
    { href: `${base}/accounts`, label: 'Accounts', icon: 'link' },
    { href: `${base}/people`, label: 'People', icon: 'users' },
    { href: `${base}/members`, label: 'Team', icon: 'users' },
    { href: `${base}/settings`, label: 'Settings', icon: 'settings' },
  ] : [];
  const switcher: NavItem[] = businesses.map((b) => ({ href: `/w/${b.id}/posts`, label: b.name, icon: 'home', color: b.color, count: b.needs }));

  async function doSignOut() {
    'use server';
    await signOut();
    redirect('/login');
  }

  return (
    <div className="app">
      {practiceMode() && <div className="practice" role="note">Practice mode: every business, post and number on this screen is made up.</div>}
      <aside className="side">
        <Link href="/" className="brand"><Mark /> Own Your Post</Link>
        {newHref ? (
          <Link className="button" href={newHref}><Icon name="plus" /> New post</Link>
        ) : !current && firstWritable ? (
          <details className="menu plain-summary">
            <summary className="button" style={{ width: '100%' }}><Icon name="plus" /> New post</summary>
            <div className="pop left">
              {businesses.filter((b) => can(b.role, 'post.draft')).map((b) => (
                <Link key={b.id} href={`/w/${b.id}/posts/new`}><span className="dot" style={{ ['--biz' as string]: b.color }} />{b.name}</Link>
              ))}
            </div>
          </details>
        ) : null}
        <BusinessSwitcher current={current ? { name: current.name, color: current.color, href: `/w/${current.id}/posts` } : undefined} businesses={switcher} total={home.count ?? 0} />
        {current ? (
          <NavLinks items={section} label={current.name} />
        ) : (
          <NavLinks items={[{ ...home, label: 'Overview', count: undefined }, ...(businesses.length > 1 ? [{ href: '/calendar', label: 'All calendars', icon: 'calendar' as const }] : []), linkAccounts]} label="Home" />
        )}
        <div className="side-foot">
          {current && <NavLinks items={[{ ...home, label: 'All businesses' }, ...(businesses.length > 1 ? [{ href: '/calendar', label: 'All calendars', icon: 'calendar' as const }] : []), linkAccounts]} label="Home" />}
          <span className="muted clip" title={email}>{email}</span>
          <form action={doSignOut}><button type="submit" className="ghost sm"><Icon name="out" size={16} /> Sign out</button></form>
          <span className="muted small"><kbd>N</kbd> new post · <kbd>/</kbd> search</span>
        </div>
      </aside>

      <div style={{ minWidth: 0 }}>
        <header className="mobile-bar">
          <Link href="/" className="brand" style={{ padding: 0, fontSize: 19 }}><Mark size={24} /> {current ? current.name : 'Own Your Post'}</Link>
          <form action={doSignOut}><button type="submit" className="ghost sm">Sign out</button></form>
        </header>
        <main id="main" className="main">
          {failed && <p className="notice bad" role="alert">We could not load all of your businesses just now. What you see may be incomplete. Refresh to try again.</p>}
          {children}
        </main>
      </div>

      <TabBar
        newHref={newHref ?? (firstWritable ? `/w/${firstWritable.id}/posts/new` : null)}
        items={base ? [{ ...home, label: 'Home' }, section[0]!, section[1]!] : [{ ...home, label: 'Home' }, ...(switcher[0] ? [{ ...switcher[0], label: 'Calendar', icon: 'calendar' as const, color: undefined }] : [])]}
        more={[linkAccounts, ...(businesses.length > 1 ? [{ href: '/calendar', label: 'All calendars', icon: 'calendar' as const }] : []), ...section.slice(2), ...switcher, { href: '/onboarding', label: 'Add a business', icon: 'plus' }]}
      />
      <Shortcuts newHref={newHref} />
    </div>
  );
}
