import type { Metadata } from 'next';
import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { Icon } from '@/app/ui/icons';
import { requireWorkspaceAction } from '@/lib/auth';
import { signedMediaUrls } from '@/lib/media-server';
import { can } from '@/lib/permissions';
import { formatInZone } from '@/lib/status';
import { userClient } from '@/lib/supabase/server';
import { removePhotos, saveDescription } from './actions';
import { MediaView, fileName, isVideo } from '@/app/ui/media-view';
import { Proposals, type Proposal } from './proposals';
import { Uploader } from './uploader';

export const metadata: Metadata = { title: 'Library' };

const NOTICES: Record<string, (n: string) => { kind: 'ok' | 'bad'; text: string }> = {
  removed: () => ({ kind: 'ok', text: 'Photo deleted.' }),
  removed_many: (n) => ({ kind: 'ok', text: `${n === '1' ? '1 photo' : `${n} photos`} deleted.` }),
  removed_some: (n) => ({ kind: 'bad', text: `${n === '1' ? '1 photo was' : `${n} photos were`} deleted. The rest are on a post, so they stay.` }),
  described: () => ({ kind: 'ok', text: 'Description saved.' }),
  none_picked: () => ({ kind: 'bad', text: 'Tick at least one photo first.' }),
  in_use: () => ({ kind: 'bad', text: 'That photo is on a post, so it stays.' }),
  applied: (n) => ({ kind: 'ok', text: `Done. ${n === '1' ? '1 post shows' : `${n} posts show`} it now.` }),
  applied_some: (n) => ({ kind: 'bad', text: `${n === '1' ? '1 post shows' : `${n} posts show`} it now. The rest already had a photo or video, or had gone out or been deleted, so they were left as they were.` }),
  applied_stopped: (n) => ({ kind: 'bad', text: `${n === '1' ? '1 post shows' : `${n} posts show`} it now, then something went wrong. The rest are still listed below; try again.` }),
  consent_needed: () => ({ kind: 'bad', text: 'Tick the box about children first. Nothing changed.' }),
  dismissed: () => ({ kind: 'ok', text: 'Dropped. It stays in the library.' }),
  failed: () => ({ kind: 'bad', text: 'That did not go through. Nothing changed. Try again.' }),
};

const LIMIT = 1000;
/** How many the Library shows at first, and adds with each "Show more". */
const BATCH = 24;
const megabytes = (bytes: number) => (bytes < 100_000 ? '0.1' : (bytes / 1_000_000).toFixed(1));

export default async function MediaPage({ params, searchParams }: PageProps<'/w/[workspaceId]/media'>) {
  const { workspaceId } = await params;
  const sp = await searchParams;
  const { role, workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const { data: assets, error } = await supabase
    .from('media_assets')
    .select('id, mime, r2_key, bytes, width, height, alt_text, created_at, post_media(post_id)')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(LIMIT);
  const all = (assets ?? []).filter((a) => a.mime.startsWith('image/') || a.mime.startsWith('video/'));
  const show = sp.show === 'unused' || sp.show === 'undescribed' ? sp.show : 'all';
  const unused = all.filter((a) => (a.post_media as unknown[]).length === 0);
  const undescribed = all.filter((a) => !a.alt_text);
  const matching = show === 'unused' ? unused : show === 'undescribed' ? undescribed : all;
  const asked = Number(sp.count);
  const count = Number.isInteger(asked) && asked > BATCH ? Math.min(asked, LIMIT) : BATCH;
  const list = matching.slice(0, count);
  const [{ data: proposed }, { data: holds }] = await Promise.all([
    // Row security limits both reads to this business's members.
    supabase.from('media_proposals')
      .select('asset_id, posts(id, scheduled_at, base_caption, deleted_at, post_targets(status, scheduled_in_app, social_accounts(platform)))')
      .eq('workspace_id', workspaceId).order('created_at', { ascending: true }).limit(2000),
    supabase.from('workspace_holds').select('require_child_consent').eq('workspace_id', workspaceId).maybeSingle(),
  ]);
  type ProposedRow = { asset_id: string; posts: { id: string; scheduled_at: string | null; base_caption: string; deleted_at: string | null;
    post_targets: { status: string; scheduled_in_app: string | null; social_accounts: { platform: string } | null }[] } | null };
  const byAsset = new Map(all.map((a) => [a.id, a]));
  const proposedRows = (proposed ?? []) as unknown as ProposedRow[];
  // Only what this page shows gets a link, not the whole library.
  const urls = await signedMediaUrls([...list, ...proposedRows.flatMap((r) => byAsset.get(r.asset_id) ?? [])].map((a) => a.r2_key));
  const proposals: Proposal[] = [];
  for (const r of proposedRows) {
    const a = byAsset.get(r.asset_id);
    if (!a || !r.posts || r.posts.deleted_at) continue;
    let item = proposals.find((x) => x.assetId === r.asset_id);
    if (!item) proposals.push(item = { assetId: a.id, url: urls.get(a.r2_key) ?? null, mime: a.mime, alt: a.alt_text, posts: [] });
    const shown = r.posts.post_targets.filter((t) => t.status !== 'cancelled' || !!t.scheduled_in_app);
    item.posts.push({ id: r.posts.id, at: r.posts.scheduled_at, caption: r.posts.base_caption, platforms: shown.flatMap((t) => (t.social_accounts ? [t.social_accounts.platform] : [])) });
  }
  for (const p of proposals) p.posts.sort((x, y) => (x.at ?? '').localeCompare(y.at ?? ''));
  const editor = can(role, 'media.upload');
  const writer = can(role, 'post.draft');
  const used = all.reduce((sum, a) => sum + (a.bytes ?? 0), 0);
  const noticeKey = typeof sp.notice === 'string' ? sp.notice : '';
  const n = NOTICES[noticeKey]?.(typeof sp.n === 'string' ? sp.n : '0');
  const base = `/w/${workspaceId}`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Library</h1>
          <p className="sub">
            {all.length === 1 ? '1 item' : `${all.length} photos and videos`}, {megabytes(used)} MB of the 1,000 MB the free plan holds across your businesses
          </p>
        </div>
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {error && <p className="notice bad" role="alert">We could not load the photos. Refresh to try again.</p>}
      {(assets ?? []).length >= LIMIT && <p className="notice warn" role="status">Only the newest {LIMIT.toLocaleString('en-US')} photos are shown and counted here.</p>}
      <Proposals workspaceId={workspaceId} items={proposals} timezone={workspace.timezone} childConsent={!!holds?.require_child_consent} mayApply={writer} />
      {editor && <Uploader workspaceId={workspaceId} />}

      {all.length > 0 && (
        <nav className="seg" aria-label="Show" style={{ alignSelf: 'flex-start' }}>
          <Link href={`${base}/media`} aria-current={show === 'all' ? 'true' : undefined}>All ({all.length})</Link>
          <Link href={`${base}/media?show=unused`} aria-current={show === 'unused' ? 'true' : undefined}>Not on a post ({unused.length})</Link>
          <Link href={`${base}/media?show=undescribed`} aria-current={show === 'undescribed' ? 'true' : undefined}>No description ({undescribed.length})</Link>
        </nav>
      )}

      {!error && all.length === 0 && (
        <section className="card"><div className="empty">
          <Icon name="image" size={28} />
          <strong>No photos yet</strong>
          <span>Photos you add to a post show up here too, ready to use again.</span>
        </div></section>
      )}
      {all.length > 0 && list.length === 0 && (
        <section className="card"><div className="empty"><strong>{show === 'unused' ? 'Every photo is on a post' : 'Every photo has a description'}</strong></div></section>
      )}

      {list.length > 0 && (
        <>
          <ul className="lib">
            {list.map((a, i) => {
              const onPosts = (a.post_media as unknown[]).length;
              return (
                <li key={a.id} className="lib-card">
                  {urls.get(a.r2_key)
                    ? <MediaView src={urls.get(a.r2_key)!} video={isVideo(a.mime)} controls={isVideo(a.mime)} alt={a.alt_text ?? `${isVideo(a.mime) ? 'Video' : 'Photo'} ${i + 1}, no description yet`} />
                    : <span className="muted" style={{ padding: 12 }}>{a.r2_key.split('/').pop()}</span>}
                  {editor && onPosts === 0 && (
                    <input type="checkbox" className="sel" name="photo" value={a.id} form="bulk-photos" aria-label={`Select photo ${i + 1}`} />
                  )}
                  <div className="body">
                    <div className="chips">
                      <span className={`chip ${onPosts ? 'blue' : 'grey'}`}>{onPosts === 0 ? 'Not on a post' : onPosts === 1 ? 'On 1 post' : `On ${onPosts} posts`}</span>
                      {!a.alt_text && <span className="chip amber">No description</span>}
                    </div>
                    <span className="muted">
                      {formatInZone(a.created_at, workspace.timezone, { month: 'short', day: 'numeric' })}
                      {a.width && a.height ? ` · ${a.width}×${a.height}` : ''} · {megabytes(a.bytes ?? 0)} MB
                    </span>
                    {isVideo(a.mime) && <span className="muted file-name">{fileName(a.r2_key)}</span>}
                    {editor ? (
                      <form action={saveDescription.bind(null, workspaceId, a.id)} className="stack" style={{ gap: 6 }}>
                        <input type="hidden" name="show" value={show} />
                        <input type="hidden" name="count" value={count} />
                        <textarea name="alt" rows={2} maxLength={1000} defaultValue={a.alt_text ?? ''} placeholder="Describe it for people who can’t see it" aria-label={`Description of photo ${i + 1}`} />
                        <div className="row">
                          <button type="submit" className="secondary sm">Save description</button>
                          {writer && <Link className="button ghost sm" href={`${base}/posts/new?media=${a.id}`}><Icon name="plus" size={15} /> New post</Link>}
                        </div>
                      </form>
                    ) : a.alt_text && <span className="small">{a.alt_text}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
          {matching.length > list.length && (
            <div className="row">
              <Link className="button secondary" scroll={false} href={`${base}/media?${show === 'all' ? '' : `show=${show}&`}count=${count + BATCH}`}>
                Show {Math.min(BATCH, matching.length - list.length)} more
              </Link>
              <span className="muted">Showing {list.length} of {matching.length}</span>
            </div>
          )}
          {editor && (
            <form id="bulk-photos" action={removePhotos.bind(null, workspaceId)} className="row">
              <input type="hidden" name="show" value={show} />
              <input type="hidden" name="count" value={count} />
              <ConfirmSubmit danger label="Delete the ticked photos" confirmLabel="Yes, delete them for good" keepLabel="Keep" question="Delete the ticked photos? This can’t be undone." />
              <span className="muted">Only photos that aren’t on a post can be ticked. A photo on a post stays, because that post’s page still shows it.</span>
            </form>
          )}
        </>
      )}
    </>
  );
}
