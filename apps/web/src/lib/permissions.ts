// One permission module shared by pages, server actions, the REST API, the MCP server and agent tools.
// Mirrors the role table in docs/spec/data-model.md. Deny by default.

export const ROLES = ['owner', 'admin', 'editor', 'approver', 'viewer', 'client_viewer'] as const;
export type Role = (typeof ROLES)[number];

export type Action =
  | 'workspace.read'
  | 'post.draft'
  | 'post.approve'
  | 'post.schedule_without_approval'
  | 'account.connect'
  | 'account.disconnect' // irreversible: needs explicit confirmation
  | 'post.delete_published' // irreversible: needs explicit confirmation
  | 'brand.edit'
  | 'brand.suggest'
  | 'policy.edit'
  | 'holds.edit'
  | 'members.read'
  | 'members.manage'
  | 'media.upload'
  | 'billing.manage'
  | 'api_keys.manage'
  | 'webhooks.manage';

export interface WorkspaceSettings {
  approvalRequired: boolean; // workspace requires approval before scheduling
  editorsMayApprove: boolean;
}

const ALWAYS: Record<Action, readonly Role[]> = {
  'workspace.read': ['owner', 'admin', 'editor', 'approver', 'viewer'],
  'post.draft': ['owner', 'admin', 'editor'],
  'post.approve': ['owner', 'admin', 'approver'],
  'post.schedule_without_approval': ['owner', 'admin'],
  'account.connect': ['owner', 'admin'],
  'account.disconnect': ['owner', 'admin'],
  'post.delete_published': ['owner', 'admin'],
  'brand.edit': ['owner', 'admin'],
  'brand.suggest': ['owner', 'admin', 'editor'],
  'policy.edit': ['owner'],
  'holds.edit': ['owner'],
  'members.read': ['owner', 'admin', 'editor', 'approver', 'viewer'],
  'members.manage': ['owner', 'admin'],
  'media.upload': ['owner', 'admin', 'editor'],
  'billing.manage': ['owner'],
  'api_keys.manage': ['owner', 'admin'],
  'webhooks.manage': ['owner', 'admin'],
};

export const IRREVERSIBLE: ReadonlySet<Action> = new Set(['account.disconnect', 'post.delete_published']);

export function can(role: Role | null | undefined, action: Action, ws?: WorkspaceSettings): boolean {
  if (!role) return false;
  if (ALWAYS[action].includes(role)) return true;
  if (!ws) return false;
  if (action === 'post.approve' && role === 'editor') return ws.editorsMayApprove;
  if (action === 'post.schedule_without_approval' && role === 'editor') return !ws.approvalRequired;
  return false;
}

// Who may grant which role. Only owners create owners or admins.
export function canAssignRole(actor: Role | null | undefined, target: Role): boolean {
  if (actor === 'owner') return true;
  if (actor === 'admin') return target !== 'owner' && target !== 'admin';
  return false;
}

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner', admin: 'Admin', editor: 'Editor', approver: 'Approver', viewer: 'Viewer', client_viewer: 'Client viewer',
};

/** What each role can do, in the order the members page lists them. Keep in step with ALWAYS above. */
export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including the business rules and its name.',
  admin: 'Schedules posts, approves them, and manages accounts and members.',
  editor: 'Writes posts and uploads photos. Their posts wait for approval.',
  approver: 'Approves or sends back posts. Can’t write them.',
  viewer: 'Sees the calendar. Changes nothing.',
  client_viewer: 'Not available yet.',
};

/** Roles the members form offers. A client viewer can't open the app yet (client links aren't built), so it isn't one. */
export const ASSIGNABLE_ROLES: readonly Role[] = ROLES.filter((r) => r !== 'client_viewer');
