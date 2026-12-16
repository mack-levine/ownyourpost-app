import type { Metadata } from 'next';
import Link from 'next/link';
import { accountNotice } from '@/lib/account-notices';
import { LINK_FAILED, PLATFORM_ORDER } from '@/lib/link-accounts';
import { can } from '@/lib/permissions';
import { metaReady as readMetaReady } from '@/lib/platform-apps';
import { userClient } from '@/lib/supabase/server';
import { Icon } from '../ui/icons';
import { PlatformGrid, type GridAccount } from '../ui/platform-grid';
import { AppShell, loadBusinesses } from '../ui/shell';

export const metadata: Metadata = { title: 'Link accounts' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Every business, every platform, on one screen: what is linked, and a short form to link what is not.
export default async function LinkAccountsPage({ searchParams }: PageProps<'/link'>) {
  const { notice, why, w, p } = await searchParams;
  const { businesses, failed } = await loadBusinesses();
  const ids = businesses.map((b) => b.id);
  const supabase = await userClient();
  // Row-level security limits both reads to the businesses this person belongs to.
  const [{ data: accounts, error }, { data: holds, error: holdsError }, metaReady] = ids.length ? await Promise.all([
    supabase.from('social_accounts').select('id, workspace_id, platform, handle, status, publish_mode')
      .in('workspace_id', ids).is('removed_at', null).order('handle').limit(2000),
    supabase.from('workspace_holds').select('workspace_id, blocked_platforms').in('workspace_id', ids),
    readMetaReady(),
  ]) : [{ data: [], error: null }, { data: [], error: null }, new Set<string>()];

  const n = accountNotice(notice, why);
  const noticeFor = typeof w === 'string' && UUID.test(w) ? w : null;
  const all = (accounts ?? []) as (GridAccount & { workspace_id: string })[];
  const linkedCount = all.length;

  return (
    <AppShell>
      <div className="page-head">
        <div>
          <h1>Link accounts</h1>
          <p className="sub">
            Pick a platform under a business, type its handle, and it is linked.
            {businesses.length > 0 && ` ${linkedCount === 1 ? '1 account is' : `${linkedCount} accounts are`} linked so far.`}
          </p>
        </div>
        <Link className="button secondary" href="/onboarding"><Icon name="plus" /> Add a business</Link>
      </div>

      {n && !noticeFor && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {(error || holdsError || failed) && <p className="notice bad" role="alert">We could not load every account just now, so a platform may look unlinked when it is not. Refresh to try again.</p>}

      <p className="notice info">
        <strong>What linking does.</strong> On Bluesky, Threads, Instagram, Facebook, X, LinkedIn, Mastodon, Telegram, Discord and Slack, Own Your Post publishes by itself once you approve it. On every other platform
        you press Post yourself: we remind you at the time with the words and photos ready, and keeps the record.
      </p>

      {businesses.length === 0 && !failed && (
        <section className="card">
          <div className="empty">
            <strong>Add a business first</strong>
            <span>Accounts belong to a business, so each business keeps its own.</span>
            <Link className="button" href="/onboarding"><Icon name="plus" /> Add a business</Link>
          </div>
        </section>
      )}

      {businesses.map((b) => {
        const mine = all.filter((a) => a.workspace_id === b.id);
        const blocked = new Set<string>((holds ?? []).find((h) => h.workspace_id === b.id)?.blocked_platforms ?? []);
        const mayLink = can(b.role, 'account.connect');
        const platformsLinked = new Set(mine.map((a) => a.platform)).size;
        const open = noticeFor === b.id && typeof notice === 'string' && LINK_FAILED.has(notice) && typeof p === 'string' ? p : undefined;
        return (
          <section key={b.id} className="card" id={`b-${b.id}`} aria-labelledby={`t-${b.id}`}>
            <div className="card-head">
              <div className="row" style={{ gap: 10 }}>
                <span className="dot" style={{ ['--biz' as string]: b.color, width: 12, height: 12 }} />
                <h2 id={`t-${b.id}`}>{b.name}</h2>
                <span className="muted">{platformsLinked} of {PLATFORM_ORDER.length - blocked.size} platforms linked</span>
              </div>
              <Link className="button ghost sm" href={`/w/${b.id}/accounts`}>Manage or remove</Link>
            </div>
            {n && noticeFor === b.id && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
            {!mayLink && <p className="muted">Only an owner or admin of {b.name} links accounts.</p>}
            <PlatformGrid
              workspaceId={b.id} business={b.name} accounts={mine} blocked={blocked} mayLink={mayLink}
              metaReady={metaReady} back="link" connectHere openPlatform={open}
            />
          </section>
        );
      })}
    </AppShell>
  );
}
