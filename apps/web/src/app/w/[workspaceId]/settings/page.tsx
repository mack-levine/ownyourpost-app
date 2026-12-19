import type { Metadata } from 'next';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { userClient } from '@/lib/supabase/server';
import { PLATFORM_LABELS } from '@/lib/platforms';
import Link from 'next/link';
import { Icon } from '@/app/ui/icons';
import { Pf } from '@/app/ui/platform';
import { repliesOn } from '@/lib/replies/service';
import { saveDetails, saveHolds } from './actions';

export const metadata: Metadata = { title: 'Settings' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  rules: { kind: 'ok', text: 'Rules saved.' },
  details: { kind: 'ok', text: 'Saved. Posts keep their exact moment; times are now shown in the new zone.' },
  bad_name: { kind: 'bad', text: 'Enter a name of 80 characters or fewer.' },
  bad_timezone: { kind: 'bad', text: 'Pick a time zone from the list.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' },
};

export default async function SettingsPage({ params, searchParams }: PageProps<'/w/[workspaceId]/settings'>) {
  const { workspaceId } = await params;
  const { notice, saved } = await searchParams;
  const { role, workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const { data: holds } = await supabase.from('workspace_holds').select('*').eq('workspace_id', workspaceId).maybeSingle();
  const editable = can(role, 'holds.edit');
  const blocked = new Set<string>(holds?.blocked_platforms ?? []);
  const n = saved === '1' ? NOTICES.rules : typeof notice === 'string' ? NOTICES[notice] : undefined;
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes(workspace.timezone)) zones.unshift(workspace.timezone);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="sub">Name, time zone and the rules Own Your Post enforces for this business</p>
        </div>
        <div className="row">
          {repliesOn(workspaceId) && <Link className="button secondary" href={`/w/${workspaceId}/settings/replies`}><Icon name="link" /> Own Your Replies</Link>}
          {can(role, 'api_keys.manage') && <Link className="button secondary" href={`/w/${workspaceId}/settings/api`}>API and webhooks</Link>}
          {can(role, 'members.manage') && <Link className="button secondary" href={`/w/${workspaceId}/activity`}><Icon name="activity" /> Activity log</Link>}
          {can(role, 'members.manage') && <Link className="button secondary" href={`/w/${workspaceId}/settings/export`}>Export everything</Link>}
        </div>
      </div>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
      {!editable && <p className="muted">Only the owner can change these.</p>}

      <section className="card">
        <h2>Business details</h2>
        <form action={saveDetails.bind(null, workspaceId)} className="stack">
          <fieldset disabled={!editable} className="stack">
            <legend>Name and time zone</legend>
            <label>
              Business name
              <input name="name" required maxLength={80} defaultValue={workspace.name} autoComplete="off" />
            </label>
            <label>
              Time zone
              <select name="timezone" defaultValue={workspace.timezone}>
                {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </select>
              <span className="muted">Changing it doesn’t move any post. Each keeps its exact moment and is shown in the new zone.</span>
            </label>
          </fieldset>
          {editable && <div className="row"><button type="submit">Save details</button></div>}
        </form>
      </section>

      <section className="card">
        <h2>Rules for this business</h2>
        <p className="muted">Own Your Post enforces these for everyone, whatever their role.</p>
        <form action={saveHolds.bind(null, workspaceId)} className="stack">
          <fieldset disabled={!editable}>
            <legend>Never post to</legend>
            <div className="pick">
              {Object.entries(PLATFORM_LABELS).map(([key, label]) => (
                <label key={key}>
                  <input type="checkbox" name="blocked" value={key} defaultChecked={blocked.has(key)} /> <Pf platform={key} /> {label}
                </label>
              ))}
            </div>
            <p className="muted">A ticked platform is blocked: no account can be added for it and no post can go to it.</p>
          </fieldset>
          <fieldset disabled={!editable}>
            <legend>Extra protection</legend>
            <label className="check">
              <input type="checkbox" name="require_child_consent" defaultChecked={holds?.require_child_consent ?? false} />
              Photos need a tick that no child appears, or that a parent has said yes, before they can be scheduled
            </label>
            <label className="check">
              <input type="checkbox" name="require_owner_approval_for_changes" defaultChecked={holds?.require_owner_approval_for_changes ?? false} />
              Everything waits for the owner: only the owner schedules posts, approves them, and adds accounts
            </label>
            {holds?.lock_account_names && <input type="hidden" name="lock_account_names" value="on" />}
          </fieldset>
          <p className="muted">Platform disclosure labels are never switched on by Own Your Post.</p>
          {editable && <div className="row"><button type="submit">Save rules</button></div>}
        </form>
      </section>
    </>
  );
}
