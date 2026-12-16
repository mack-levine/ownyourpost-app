// Whether Own Your Replies is switched on for a business. No imports, so tests and pages can share it.
type Env = Record<string, string | undefined>;

/** On only with REPLIES_ENABLED=on. REPLIES_WORKSPACES (comma-separated workspace ids) limits it to those businesses;
 *  a production build with no list keeps it off everywhere, so switching it on can't reach other people's businesses. */
export function repliesOn(workspaceId?: string, env: Env = process.env): boolean {
  if (env.REPLIES_ENABLED !== 'on') return false;
  const list = (env.REPLIES_WORKSPACES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) return env.NODE_ENV !== 'production';
  return !!workspaceId && list.includes(workspaceId);
}
