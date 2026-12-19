import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon } from '@/app/ui/icons';
import { loadBusinesses } from '@/app/ui/shell';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { ExportButton } from './export-button';

export const metadata: Metadata = { title: 'Export everything' };

export default async function ExportPage({ params }: PageProps<'/w/[workspaceId]/settings/export'>) {
  const { workspaceId } = await params;
  const { workspace } = await requireWorkspaceAction(workspaceId, 'members.manage');
  const mine = (await loadBusinesses()).businesses.filter((b) => can(b.role, 'members.manage')).map((b) => ({ id: b.id, name: b.name }));
  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/settings`}><Icon name="left" size={14} /> Settings</Link>
          <h1>Export everything</h1>
          <p className="sub">Your posts, drafts, photos, videos, accounts and numbers, in one .zip you keep</p>
        </div>
      </div>
      <section className="card stack">
        <p>
          One file with everything Own Your Post keeps: every post and draft (deleted ones too), each account’s own words and links,
          the media library with the files themselves, your connected accounts, People, repeats, follow-up replies, every number read
          for every post, and the activity log. Plain JSON and a spreadsheet, readable anywhere.
        </p>
        <p className="muted">
          Left out on purpose: the sign-ins to your social accounts, API keys, webhook secrets and AI model keys. They would let anyone
          holding the file post as you. Your browser builds the file, so a big media library takes a minute.
        </p>
        <ExportButton current={{ id: workspaceId, name: workspace.name }} others={mine.filter((b) => b.id !== workspaceId)} />
      </section>
    </>
  );
}
