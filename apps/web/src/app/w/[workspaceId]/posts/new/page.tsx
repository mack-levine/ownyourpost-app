import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/app/ui/icons';
import { businessColor, platformLabel } from '@/app/ui/platform';
import { loadBusinesses } from '@/app/ui/shell';
import { requireWorkspaceAction } from '@/lib/auth';
import { WEEKDAYS, bestTimes, hourText } from '@/lib/best-time';
import { loadSent } from '@/lib/results-data';
import { dayKey, isDayKey, nextHour } from '@/lib/calendar';
import { SOURCE_SELECT, asLibraryPhotos, composerInitial, loadComposer } from '@/lib/composer-data';
import { userClient } from '@/lib/supabase/server';
import { loadPeople } from '@/lib/people';
import { Composer, type ComposerInitial } from './composer';
import { nativeUnavailable, repliesOn } from '@/lib/replies/service';
import { connectionOf } from '@/lib/replies/store';

export const metadata: Metadata = { title: 'New post' };

const UUID = /^[0-9a-f-]{36}$/i;

// ?from=<post> starts from another post (its words, accounts, photos and label); ?date= opens on a day
// picked on the calendar; ?media=<photo> starts with a photo from the library.
export default async function NewPostPage({ params, searchParams }: PageProps<'/w/[workspaceId]/posts/new'>) {
  const { workspaceId } = await params;
  const { from, date, media } = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const supabase = await userClient();
  const [c, { data: source }, { data: photo }, past] = await Promise.all([
    loadComposer(workspaceId),
    // Row-level security keeps both of these to this person's businesses.
    typeof from === 'string' && UUID.test(from)
      ? supabase.from('posts').select(SOURCE_SELECT).eq('id', from).eq('workspace_id', workspaceId).maybeSingle()
      : Promise.resolve({ data: null }),
    typeof media === 'string' && UUID.test(media)
      ? supabase.from('media_assets').select('id, r2_key, alt_text, mime').eq('id', media).eq('workspace_id', workspaceId).maybeSingle()
      : Promise.resolve({ data: null }),
    loadSent(workspaceId, 90),
  ]);
  // The best day and the best hour are ranked apart, so they are shown apart, never as one slot. The Results page
  // explains how they are worked out.
  const best = bestTimes(past.sent, past.results, workspace.timezone).filter((b) => b.day && b.hour);

  const live = new Set(c.accounts.map((a) => a.id));
  let initial: ComposerInitial | undefined;
  if (source) {
    // A copy starts from every account the earlier post was written for, cancelled ones included.
    const copy = { ...(source as unknown as Parameters<typeof composerInitial>[0]) };
    copy.post_targets = copy.post_targets.map((t) => ({ ...t, status: 'draft' }));
    initial = await composerInitial(copy, live);
  } else if (photo) {
    initial = { caption: '', overrides: {}, photos: await asLibraryPhotos([photo]), label: '' };
  }
  const now = new Date();
  const today = dayKey(now, workspace.timezone);
  const start = isDayKey(date) && date >= today ? { date, time: date === today ? nextHour(now, workspace.timezone).time : '09:00' } : nextHour(now, workspace.timezone);
  const direct = role === 'owner' || (role === 'admin' && !c.ownerApproves);
  const conn = repliesOn(workspaceId) ? await connectionOf(workspaceId) : null;
  const replies = repliesOn(workspaceId) ? {
    connected: conn?.status === 'active' ? { brand: conn.email_brand_name, list: conn.email_list_name } : null,
    settingsHref: `/w/${workspaceId}/settings/replies`, nativeWhy: nativeUnavailable(),
  } : undefined;

  const people = await loadPeople(workspaceId);
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/posts`}><Icon name="left" size={14} /> Calendar</Link>
          <h1>{source ? 'New post from an earlier one' : 'New post'}</h1>
        </div>
      </div>
      {best.length > 0 && c.accounts.length > 0 && (
        <p className="muted">
          What has done best so far: {best.map((b, i) => <span key={b.platform}>{i > 0 && '; '}{platformLabel(b.platform)}: {WEEKDAYS[b.day!.at]}s, and posts around {hourText(b.hour!.at)}</span>)}.{' '}
          <Link href={`/w/${workspaceId}/results?days=90`}>How this is worked out</Link>
        </p>
      )}
      {c.accounts.length === 0 ? (
        <section className="card">
          <div className="empty">
            <strong>A post needs somewhere to go</strong>
            <span>Add an account first. It takes a few seconds and costs nothing.</span>
            <Link className="button" href={`/w/${workspaceId}/accounts#add`}><Icon name="plus" /> Add an account</Link>
          </div>
        </section>
      ) : (
        <Composer people={people}
          workspaceId={workspaceId} business={workspace.name} color={(await loadBusinesses()).businesses.find((b) => b.id === workspaceId)?.color ?? businessColor(workspaceId)} accounts={c.accounts} boards={c.boards} library={c.library} labels={c.labels}
          today={today} start={start} timezone={workspace.timezone} childConsent={c.childConsent} needsApproval={!direct} initial={initial}
          submissionKey={randomUUID()} replies={replies}
          followUp={role === 'owner' || role === 'admin' ? { initial: null } : undefined}
        />
      )}
    </>
  );
}
