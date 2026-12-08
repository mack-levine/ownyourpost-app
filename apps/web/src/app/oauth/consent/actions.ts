'use server';

import { createHash, randomBytes } from 'node:crypto';
import { redirect } from 'next/navigation';
import { PermissionError, requireUser, requireWorkspaceAction } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';

// The person's answer on /oauth/consent. Supabase Auth is told yes first and hands back the way to the app, but
// the person is sent there only after the business and access they picked are saved as a connection (migration
// 0046). If saving fails, the app gets nothing.

const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const again = (authorizationId: string, problem: string): never =>
  redirect(`/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}&problem=${problem}`);

export async function approveApp(authorizationId: string, form: FormData) {
  if (!AUTHORIZATION_ID.test(authorizationId)) redirect('/');
  const workspaceId = String(form.get('business') ?? '');
  const scope = form.get('access') === 'read_write' ? 'read_write' : 'read';
  if (!UUID.test(workspaceId)) again(authorizationId, 'pick');
  try {
    await requireWorkspaceAction(workspaceId, 'api_keys.manage');
  } catch (e) {
    if (e instanceof PermissionError) again(authorizationId, 'role');
    throw e;
  }
  const { supabase, user } = await requireUser();

  // The app's id and name come from Supabase Auth again, never from the form.
  const { data: details, error } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error || !details) again(authorizationId, 'expired');
  if (!('authorization_id' in details!)) redirect(`/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`);
  const asked = details as { client: { id: string; name: string } };

  const { data: done, error: approveError } = await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true });
  if (approveError || !done?.redirect_url) again(authorizationId, 'failed');

  const { error: saveError } = await adminClient().rpc('api_oauth_connect', {
    p_actor: user.id, p_workspace_id: workspaceId, p_client_id: asked.client.id, p_client_name: asked.client.name,
    p_scope: scope, p_key_sha256: createHash('sha256').update(randomBytes(32)).digest('hex'),
  });
  if (saveError) {
    // The person is not sent back, so the app never receives the code. The approval Supabase Auth recorded stays:
    // an earlier connection for this app (if any) still works, and if there is none the consent page withdraws
    // the approval on the next try (page.tsx).
    const m = saveError.message;
    again(authorizationId, /owner_only/.test(m) ? 'owner_only' : /too_many_keys/.test(m) ? 'too_many' : /not_allowed/.test(m) ? 'role' : 'failed_connect');
  }
  redirect(done!.redirect_url);
}

export async function denyApp(authorizationId: string) {
  if (!AUTHORIZATION_ID.test(authorizationId)) redirect('/');
  const { supabase } = await requireUser();
  const { data, error } = await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) redirect('/');
  redirect(data!.redirect_url);
}
