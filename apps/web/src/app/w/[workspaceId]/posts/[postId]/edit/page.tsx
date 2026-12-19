import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Icon } from '@/app/ui/icons';
import { businessColor } from '@/app/ui/platform';
import { loadBusinesses } from '@/app/ui/shell';
import { requireWorkspaceAction } from '@/lib/auth';
import { dayKey, inputsFor, nextHour } from '@/lib/calendar';
import { SOURCE_SELECT, composerInitial, loadComposer } from '@/lib/composer-data';
import { EDITABLE } from '@/lib/status';
import { loadPeople } from '@/lib/people';
import { userClient } from '@/lib/supabase/server';
import { Composer } from '../../new/composer';
import { loadFollowUp } from '@/lib/follow-up';

export const metadata: Metadata = { title: 'Edit post' };

// Change anything about a post that hasn't gone out: its words, accounts, photos, label and time.
export default async function EditPostPage({ params }: PageProps<'/w/[workspaceId]/posts/[postId]/edit'>) {
  const { workspaceId, postId } = await params;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const supabase = await userClient();
  const [{ data: post }, c, people] = await Promise.all([
    supabase.from('posts').select(SOURCE_SELECT).eq('id', postId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle(),
    loadComposer(workspaceId),
    loadPeople(workspaceId),
  ]);
  if (!post) notFound();

  const back = `/w/${workspaceId}/posts/${postId}`;
  const source = post as unknown as Parameters<typeof composerInitial>[0] & { scheduled_at: string | null };
  const live = source.post_targets.filter((t) => t.status !== 'cancelled');
  const inApp = source.post_targets.find((t) => t.status === 'cancelled' && !!t.scheduled_in_app)?.scheduled_in_app;
  if (!live.length || live.some((t) => !EDITABLE.has(t.status)) || inApp) {
    return (
      <section className="card">
        <div className="empty">
          <strong>This post can’t be changed</strong>
          <span>
            {inApp ? `Part of it is scheduled inside ${inApp}, so change it there; Own Your Post keeps its copy as it is.`
              : live.length ? 'It is going out or has gone out.' : 'It was cancelled.'} You can still use its words and photos for a new post.
          </span>
          <div className="row">
            <Link className="button" href={`/w/${workspaceId}/posts/new?from=${postId}`}>Use as a new post</Link>
            <Link className="button secondary" href={back}>Back to the post</Link>
          </div>
        </div>
      </section>
    );
  }

  const now = new Date();
  // What the pre-flight check found, so the person editing knows what to fix. Saving re-checks the post.
  const problems = [...new Set(live.filter((t) => t.status === 'at_risk' && t.last_error_message).map((t) => t.last_error_message as string))];
  const direct = role === 'owner' || (role === 'admin' && !c.ownerApproves);
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={back}><Icon name="left" size={14} /> Back to the post</Link>
          <h1>{source.scheduled_at ? 'Edit post' : 'Edit draft'}</h1>
        </div>
      </div>
      {problems.length > 0 && (
        <div className="notice warn" role="status">
          <strong>What needs fixing:</strong> {problems.join(' ')} Fix it below and save; Own Your Post checks the post again.
        </div>
      )}
      <Composer people={people}
        workspaceId={workspaceId} business={workspace.name} color={(await loadBusinesses()).businesses.find((b) => b.id === workspaceId)?.color ?? businessColor(workspaceId)} accounts={c.accounts} boards={c.boards} library={c.library} labels={c.labels}
        today={dayKey(now, workspace.timezone)}
        start={source.scheduled_at ? inputsFor(source.scheduled_at, workspace.timezone) : nextHour(now, workspace.timezone)}
        timezone={workspace.timezone} childConsent={c.childConsent} needsApproval={!direct}
        initial={await composerInitial(source, new Set(c.accounts.map((a) => a.id)))}
        edit={{ postId, hasTime: !!source.scheduled_at, waiting: live.some((t) => t.status === 'pending_approval') }}
        followUp={role === 'owner' || role === 'admin' ? { initial: await followUpInitial(workspaceId, postId) } : undefined}
      />
    </>
  );
}

async function followUpInitial(workspaceId: string, postId: string) {
  const { followUp } = await loadFollowUp(workspaceId, postId);
  return followUp ? { enabled: followUp.enabled, body: followUp.body, delay: followUp.delay_minutes } : null;
}
