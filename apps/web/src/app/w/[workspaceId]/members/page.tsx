import type { Metadata } from 'next';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { requireWorkspaceAction } from '@/lib/auth';
import { ASSIGNABLE_ROLES, ROLE_HELP, ROLE_LABELS, can, canAssignRole, isRole } from '@/lib/permissions';
import { adminClient } from '@/lib/supabase/admin';
import { addMember, removeMember } from './actions';

export const metadata: Metadata = { title: 'Team' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  added: { kind: 'ok', text: 'Member saved.' },
  removed: { kind: 'ok', text: 'Member removed. Their access ended now.' },
  unknown: { kind: 'bad', text: 'No account uses that email yet. Ask them to sign in to Own Your Post once, then add them here.' },
  email: { kind: 'bad', text: 'Enter a full email address, like name@example.com.' },
  role: { kind: 'bad', text: 'You cannot give or change that role. Only owners manage owners and admins.' },
  last_owner: { kind: 'bad', text: 'A business needs at least one owner. Add another owner first.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' },
};

export default async function MembersPage({ params, searchParams }: PageProps<'/w/[workspaceId]/members'>) {
  const { workspaceId } = await params;
  const { notice } = await searchParams;
  const { role, userId } = await requireWorkspaceAction(workspaceId, 'members.read');
  // Emails live in auth.users, which clients cannot read; the permission check above gates this.
  const { data: members, error } = await adminClient().rpc('list_members', { p_workspace_id: workspaceId });
  const manage = can(role, 'members.manage');
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const offered = ASSIGNABLE_ROLES.filter((r) => canAssignRole(role, r));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Team</h1>
          <p className="sub">Who can see and change this business</p>
        </div>
      </div>
      <section className="card">
        <h2>Members</h2>
        {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
        {error ? <p className="notice bad" role="alert">We could not load members. Refresh to try again.</p> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Email</th><th scope="col">Role</th>{manage && <th scope="col"><span className="muted">Remove</span></th>}</tr></thead>
              <tbody>
                {(members ?? []).map((m: { user_id: string; email: string; role: string }) => (
                  <tr key={m.user_id}>
                    <td>{m.email}{m.user_id === userId ? <span className="muted"> (you)</span> : null}</td>
                    <td>{isRole(m.role) ? ROLE_LABELS[m.role] : m.role}</td>
                    {manage && (
                      <td>
                        {isRole(m.role) && canAssignRole(role, m.role) && (
                          <form action={removeMember.bind(null, workspaceId, m.user_id)}>
                            <ConfirmSubmit
                              label="Remove" confirmLabel="Yes, remove" keepLabel="Keep"
                              question={m.user_id === userId ? 'Remove yourself? You lose access right away.' : `Remove ${m.email}? Their access ends right away.`}
                            />
                          </form>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {manage && (
        <section className="card">
          <h2>Add someone, or change their role</h2>
          <p className="muted">They need to have signed in to Own Your Post once with this email. Invitations by email come later.</p>
          <form action={addMember.bind(null, workspaceId)} className="row" style={{ alignItems: 'flex-end' }}>
            <label style={{ flex: '1 1 220px' }}>
              Email
              <input name="email" type="email" required autoComplete="off" autoCapitalize="none" spellCheck={false} />
            </label>
            <label>
              Role
              <select name="role" defaultValue="editor">
                {offered.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </label>
            <button type="submit">Save</button>
          </form>
        </section>
      )}

      <section className="card">
        <details>
          <summary>What each role can do</summary>
          <ul className="plain">
            {ASSIGNABLE_ROLES.map((r) => <li key={r}><strong>{ROLE_LABELS[r]}:</strong> {ROLE_HELP[r]}</li>)}
          </ul>
        </details>
      </section>
    </>
  );
}
