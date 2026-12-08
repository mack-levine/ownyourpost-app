import { requireWorkspaceAction } from '@/lib/auth';
import { AppShell } from '@/app/ui/shell';
import { AlertsBanner } from './alerts-banner';

export default async function WorkspaceLayout({ children, params }: LayoutProps<'/w/[workspaceId]'>) {
  const { workspaceId } = await params;
  await requireWorkspaceAction(workspaceId, 'workspace.read');
  return (
    <AppShell currentId={workspaceId}>
      <AlertsBanner workspaceId={workspaceId} />
      {children}
    </AppShell>
  );
}
