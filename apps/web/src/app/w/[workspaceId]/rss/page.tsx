import type { Metadata } from 'next';
import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { Icon } from '@/app/ui/icons';
import { Pf, handleText, platformLabel } from '@/app/ui/platform';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { feedProblem } from '@/lib/rss-check';
import { formatInZone } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { addFeed, checkFeedNow, removeFeed } from './actions';

export const metadata: Metadata = { title: 'RSS feeds' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: (n: number) => string }> = {
  added: { kind: 'ok', text: (n) => n ? 'Feed added. Its newest item is now a draft. New items become drafts as they appear.' : 'Feed added. New items become drafts as they appear.' },
  added_unread: { kind: 'bad', text: () => 'Feed added, but it could not be read just now. The reason is shown below. Own Your Post tries again later.' },
  checked: { kind: 'ok', text: (n) => n === 0 ? 'Read just now. Nothing new.' : n === 1 ? 'Read just now. 1 new draft.' : `Read just now. ${n} new drafts.` },
  check_failed: { kind: 'bad', text: () => 'The feed could not be read. The reason is shown below.' },
  removed: { kind: 'ok', text: () => 'Feed removed. The drafts it made are still on the calendar.' },
  bad_url: { kind: 'bad', text: () => 'Paste the feed’s full address, starting with https://.' },
  url_has_login: { kind: 'bad', text: () => 'That address has a name or password in it. Own Your Post only reads public feeds; paste the address without them.' },
  no_accounts: { kind: 'bad', text: () => 'Pick at least one account for the drafts.' },
  unknown_account: { kind: 'bad', text: () => 'One of those accounts is no longer here, or this business doesn’t post there. Pick again.' },
  feed_exists: { kind: 'bad', text: () => 'That feed is already here.' },
  too_many_feeds: { kind: 'bad', text: () => 'A business can have up to 20 feeds. Remove one first.' },
  failed: { kind: 'bad', text: () => 'That did not go through. Nothing changed. Try again.' },
};

interface Feed {
  id: string; url: string; title: string | null; account_ids: string[]; added_at: string; checked_at: string | null; ok_at: string | null;
  last_error: string | null; next_check_at: string;
}
interface Item { id: string; title: string; link: string | null; post_id: string | null; seen_at: string; feed_id: string }

export default async function RssPage({ params, searchParams }: PageProps<'/w/[workspaceId]/rss'>) {
  const { workspaceId } = await params;
  const { notice, n } = await searchParams;
  const { role, workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const [{ data: feedRows }, { data: accountRows }, { data: itemRows }] = await Promise.all([
    supabase.from('rss_feeds').select('id, url, title, account_ids, added_at, checked_at, ok_at, last_error, next_check_at')
      .eq('workspace_id', workspaceId).is('removed_at', null).order('added_at'),
    supabase.from('social_accounts').select('id, platform, handle').eq('workspace_id', workspaceId).is('removed_at', null).order('platform'),
    supabase.from('rss_items').select('id, title, link, post_id, seen_at, feed_id').eq('workspace_id', workspaceId).not('post_id', 'is', null)
      .order('seen_at', { ascending: false }).limit(20),
  ]);
  const feeds = (feedRows ?? []) as Feed[];
  const accounts = (accountRows ?? []) as { id: string; platform: string; handle: string }[];
  const items = (itemRows ?? []) as Item[];
  const byAccount = new Map(accounts.map((a) => [a.id, a]));
  const host = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };
  const nameOf = new Map(feeds.map((f) => [f.id, f.title ?? host(f.url)]));
  const editor = can(role, 'post.draft');
  const tz = workspace.timezone;
  const msg = typeof notice === 'string' ? NOTICES[notice] : undefined;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>RSS feeds</h1>
          <p className="sub">New items from a blog or news feed become drafts with their title and link. Nothing is scheduled until a person writes the post and gives it a time.</p>
        </div>
      </div>
      {msg && <p className={`notice ${msg.kind}`} role="status">{msg.text(Number(n) || 0)}</p>}

      {feeds.length === 0 ? (
        <section className="card">
          <div className="empty">
            <strong>No feeds yet</strong>
            <span>Add your blog’s feed and each new article becomes a draft, ready for you to finish.</span>
          </div>
        </section>
      ) : (
        <section className="card" aria-labelledby="feeds-title">
          <h2 id="feeds-title">Feeds</h2>
          <ul className="plain stack" style={{ gap: 16 }}>
            {feeds.map((f) => {
              const problem = feedProblem(f.last_error);
              return (
                <li key={f.id} className="stack" style={{ gap: 6 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong>{f.title ?? 'Not read yet'}</strong><br />
                      <a className="muted small" href={f.url} rel="noopener noreferrer" target="_blank">{f.url}</a>
                    </div>
                    <span className="pfs">
                      {f.account_ids.map((id) => byAccount.get(id)).map((a, i) => a
                        ? <span key={a.id} title={`${platformLabel(a.platform)} ${handleText(a.platform, a.handle)}`}><Pf platform={a.platform} /></span>
                        : <span key={i} className="muted small">removed account</span>)}
                    </span>
                  </div>
                  {problem
                    ? <p className="notice warn">{problem}</p>
                    : <p className="muted small">{f.ok_at ? `Read ${formatInZone(f.ok_at, tz)}. Next read around ${formatInZone(f.next_check_at, tz, { hour: 'numeric', minute: '2-digit' })}.` : 'Waiting for its first read.'}</p>}
                  {editor && (
                    <div className="row">
                      <form action={checkFeedNow.bind(null, workspaceId, f.id)}><button type="submit" className="secondary sm">Read it now</button></form>
                      <form action={removeFeed.bind(null, workspaceId, f.id)}>
                        <ConfirmSubmit small label="Remove" confirmLabel="Yes, remove it" keepLabel="Keep it"
                          question="Stop reading this feed? The drafts it made stay on the calendar." />
                      </form>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {editor && (
        <section className="card" aria-labelledby="add-title">
          <h2 id="add-title">Add a feed</h2>
          {accounts.length === 0 ? (
            <p>Drafts need an account to go to. <Link href={`/w/${workspaceId}/accounts#add`}>Add an account</Link> first.</p>
          ) : (
            <form action={addFeed.bind(null, workspaceId)} className="stack">
              <label>
                Feed address
                <input name="url" type="url" inputMode="url" required maxLength={2000} placeholder="https://yourblog.com/feed" autoComplete="off" />
                <span className="muted">Most blogs have one at /feed or /rss. Own Your Post reads it every 30 minutes.</span>
              </label>
              <fieldset>
                <legend>Drafts are for</legend>
                <div className="pick" role="group" aria-label="Accounts the drafts are for">
                  {accounts.map((a) => (
                    <label key={a.id}>
                      <input type="checkbox" name="account" value={a.id} defaultChecked={accounts.length === 1} />
                      <Pf platform={a.platform} />
                      <span>{platformLabel(a.platform)} <span className="muted">{handleText(a.platform, a.handle)}</span></span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="muted">
                The first read makes a draft from the newest item only. Each draft holds the item’s title and link, and a
                “[Fill in: …]” line for you to write; it can’t be scheduled until you do.
              </p>
              <div className="row"><button type="submit"><Icon name="plus" /> Add feed</button></div>
            </form>
          )}
        </section>
      )}

      {items.length > 0 && (
        <section className="card" aria-labelledby="items-title">
          <h2 id="items-title">Recent drafts from feeds</h2>
          <ul className="plain stack" style={{ gap: 8 }}>
            {items.map((i) => (
              <li key={i.id}>
                <Link href={`/w/${workspaceId}/posts/${i.post_id}`}>{i.title}</Link>
                <span className="muted small"> · {nameOf.get(i.feed_id) ?? 'removed feed'} · {formatInZone(i.seen_at, tz, { month: 'short', day: 'numeric' })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
