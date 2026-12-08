'use server';

import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { checkFeed } from '@/lib/rss-check';
import { adminClient } from '@/lib/supabase/admin';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function done(workspaceId: string, notice: string, n?: number): never {
  redirect(`/w/${workspaceId}/rss?notice=${notice}${n !== undefined ? `&n=${n}` : ''}`);
}

const ADD_ERRORS: [RegExp, string][] = [
  [/bad_url/, 'bad_url'], [/no_accounts/, 'no_accounts'], [/unknown_account/, 'unknown_account'],
  [/feed_exists/, 'feed_exists'], [/too_many_feeds/, 'too_many_feeds'], [/url_has_login/, 'url_has_login'],
];

/** The address as it is stored: no #part, and never a name or password (members can read it). */
function feedAddress(raw: string): string | 'bad_url' | 'url_has_login' {
  if (!/^https?:\/\/\S+$/i.test(raw) || raw.length > 2000) return 'bad_url';
  let u: URL;
  try { u = new URL(raw); } catch { return 'bad_url'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'bad_url';
  if (u.username || u.password) return 'url_has_login';
  u.hash = '';
  const out = u.toString();
  return out.length > 2000 ? 'bad_url' : out;
}

/** Adds a feed, then reads it once so the person sees at once whether it works. */
export async function addFeed(workspaceId: string, form: FormData) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  const url = feedAddress(String(form.get('url') ?? '').trim());
  const accounts = [...new Set(form.getAll('account').map(String).filter((id) => UUID.test(id)))];
  if (url === 'bad_url' || url === 'url_has_login') done(workspaceId, url);
  if (!accounts.length) done(workspaceId, 'no_accounts');
  const db = adminClient();
  const { data: feedId, error } = await db.rpc('rss_add_feed', { p_actor: userId, p_workspace_id: workspaceId, p_url: url, p_account_ids: accounts });
  if (error || typeof feedId !== 'string') done(workspaceId, ADD_ERRORS.find(([re]) => re.test(error?.message ?? ''))?.[1] ?? 'failed');
  const result = await checkFeed({ id: feedId, url });
  if (result.ok) done(workspaceId, 'added', result.drafts);
  done(workspaceId, 'added_unread');
}

async function ownFeed(workspaceId: string, feedId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'post.draft');
  if (!UUID.test(feedId)) done(workspaceId, 'failed');
  const { data } = await adminClient().from('rss_feeds').select('id, url').eq('id', feedId).eq('workspace_id', workspaceId).is('removed_at', null).maybeSingle();
  if (!data) done(workspaceId, 'failed');
  return { userId, feed: data };
}

/** Reads one feed now instead of waiting for its next turn. */
export async function checkFeedNow(workspaceId: string, feedId: string) {
  const { feed } = await ownFeed(workspaceId, feedId);
  const result = await checkFeed(feed);
  if (result.ok) done(workspaceId, 'checked', result.drafts);
  done(workspaceId, 'check_failed');
}

/** Stops reading a feed. Drafts it already made stay. */
export async function removeFeed(workspaceId: string, feedId: string) {
  const { userId } = await ownFeed(workspaceId, feedId);
  const { error } = await adminClient().rpc('rss_remove_feed', { p_actor: userId, p_workspace_id: workspaceId, p_feed_id: feedId });
  done(workspaceId, error ? 'failed' : 'removed');
}
