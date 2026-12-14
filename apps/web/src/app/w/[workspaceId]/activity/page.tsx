import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/app/ui/icons';
import { requireWorkspaceAction } from '@/lib/auth';
import { labelFor, formatInZone } from '@/lib/status';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';

export const metadata: Metadata = { title: 'Activity log' };

const PAGE = 100;

// What each recorded action means, in the words the rest of the app uses.
const WORDS: Record<string, string> = {
  'post.create': 'Wrote a post',
  'post.update': 'Edited a post',
  'post.revise': 'Changed a post’s accounts or photos',
  'post.delete': 'Deleted a post',
  'post.restore': 'Restored a deleted post',
  'post.approve': 'Approved a post',
  'post.changes_requested': 'Sent a post back for changes',
  'media.delete': 'Deleted a photo',
  'media.desk_graphic': 'Added a graphic from the daily desk',
  'account.add': 'Added an account',
  'account.add_assisted': 'Added an account',
  'account.post_by_hand': 'Switched an account back to posting by hand',
  'account.caption_max': 'Changed how long a post to an account can be',
  'account.status': 'An account’s connection changed',
  'member.set_role': 'Changed someone’s role',
  'account.connect': 'Connected an account',
  'account.remove': 'Removed an account',
  'account.by_hand': 'Switched an account back to posting by hand',
  'member.role': 'Changed someone’s role',
  'member.remove': 'Removed a member',
  'holds.update': 'Changed the business rules',
  'workspace.update': 'Changed the business name or time zone',
  'workspace.create': 'Added the business',
};

function describe(action: string, after: Record<string, unknown> | null): string {
  if (action.startsWith('target.')) {
    const to = labelFor(action.slice(7)).text;
    const reason = typeof after?.reason === 'string' ? ` (${after.reason})` : '';
    return `A post’s account moved to “${to}”${reason}`;
  }
  return WORDS[action] ?? action.replace(/[._]/g, ' ');
}

// Everything people and Own Your Post changed in this business, newest first. Owners and admins only.
export default async function ActivityPage({ params, searchParams }: PageProps<'/w/[workspaceId]/activity'>) {
  const { workspaceId } = await params;
  const before = (await searchParams).before;
  const { workspace } = await requireWorkspaceAction(workspaceId, 'members.manage');
  const supabase = await userClient();
  let q = supabase.from('audit_log').select('id, actor_kind, actor_id, action, subject_type, subject_id, after, at')
    .eq('workspace_id', workspaceId).order('at', { ascending: false }).limit(PAGE);
  if (typeof before === 'string' && !Number.isNaN(Date.parse(before))) q = q.lt('at', before);
  const [{ data: rows, error }, { data: members }] = await Promise.all([
    q,
    // Emails live in auth.users, which clients cannot read; the permission check above gates this.
    adminClient().rpc('list_members', { p_workspace_id: workspaceId }),
  ]);
  const emailOf = new Map<string, string>(((members ?? []) as { user_id: string; email: string }[]).map((m) => [m.user_id, m.email]));
  const who = (kind: string, id: string | null) => kind === 'system' ? 'Own Your Post' : kind === 'agent' ? 'The daily desk' : (id && emailOf.get(id)) || 'A former member';
  const list = rows ?? [];
  const last = list.at(-1);

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/settings`}><Icon name="left" size={14} /> Settings</Link>
          <h1>Activity log</h1>
          <p className="sub">Everything changed in {workspace.name}, newest first. Nothing here can be edited or removed.</p>
        </div>
      </div>
      {error && <p className="notice bad" role="alert">We could not load the log. Refresh to try again.</p>}
      <section className="card">
        {list.length === 0 ? <div className="empty"><strong>Nothing recorded yet</strong></div> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th></tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{formatInZone(r.at, workspace.timezone)}</td>
                    <td>{who(r.actor_kind, r.actor_id)}</td>
                    <td>
                      {describe(r.action, r.after as Record<string, unknown> | null)}
                      {r.subject_type === 'post' && r.subject_id && <> · <Link href={`/w/${workspaceId}/posts/${r.subject_id}`}>open the post</Link></>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {list.length === PAGE && last && (
          <div className="row"><Link className="button secondary" href={`/w/${workspaceId}/activity?before=${encodeURIComponent(last.at)}`}>Older</Link></div>
        )}
      </section>
    </>
  );
}
