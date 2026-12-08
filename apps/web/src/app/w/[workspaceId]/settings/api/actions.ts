'use server';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireWorkspaceAction } from '@/lib/auth';
import { practiceMode } from '@/lib/dev/fixture-client';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';
import { hasTokenKey, seal, tokenKey } from '@/lib/token-box';
import { secretBinding } from '@/lib/webhook-delivery';
import { WEBHOOK_EVENTS } from '@/lib/webhook-events';
import { newWebhookSecret } from '@/lib/webhook-sign';
import { checkWebhookUrl } from '@/lib/webhook-url';

// Keys and webhook addresses for the public API (migration 0042). Owners and admins only; the database
// functions check the role again. A new key or signing secret is returned once and never stored in the clear.

const back = (workspaceId: string, notice: string): never => redirect(`/w/${workspaceId}/settings/api?notice=${notice}`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OWNER_ONLY = 'This business asks its owner to approve posts, so only the owner can do this.';

export interface ShowOnce { value: string | null; error: string | null }

export async function createApiKey(workspaceId: string, _prev: ShowOnce, form: FormData): Promise<ShowOnce> {
  const { userId } = await requireWorkspaceAction(workspaceId, 'api_keys.manage');
  const label = String(form.get('label') ?? '').trim();
  const scope = form.get('scope') === 'read_write' ? 'read_write' : 'read';
  if (!label || label.length > 60) return { value: null, error: 'Give the key a name of up to 60 characters, such as the tool that uses it.' };
  const key = `sst_${randomBytes(32).toString('base64url')}`;
  if (practiceMode()) return { value: key, error: null };
  const { error } = await adminClient().rpc('api_key_create', {
    p_actor: userId, p_workspace_id: workspaceId, p_label: label, p_scope: scope,
    p_key_sha256: createHash('sha256').update(key).digest('hex'), p_prefix: key.slice(0, 12),
  });
  if (error) return { value: null, error: error.message === 'owner_only' ? OWNER_ONLY : /too_many_keys/.test(error.message) ? 'This business has 20 keys. Revoke one first.' : 'The key was not made. Try again.' };
  revalidatePath(`/w/${workspaceId}/settings/api`);
  return { value: key, error: null };
}

export async function revokeApiKey(workspaceId: string, keyId: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'api_keys.manage');
  if (!UUID.test(keyId)) back(workspaceId, 'failed');
  const db = adminClient();
  const { data: row } = await db.from('api_keys').select('oauth_client_id, created_by').eq('id', keyId).eq('workspace_id', workspaceId).maybeSingle();
  const { error } = await db.rpc('api_key_revoke', { p_actor: userId, p_workspace_id: workspaceId, p_key_id: keyId });
  // A connected app the revoker connected themself: Supabase Auth forgets the approval too, so the app has to ask
  // again and the person picks a business afresh. Someone else's app stops working at once either way (migration 0046).
  if (error) back(workspaceId, 'failed');
  if (row?.oauth_client_id) {
    if (row.created_by !== userId) back(workspaceId, 'revoked_app_other');
    const supabase = await userClient();
    const forgot = await supabase.auth.oauth.revokeGrant({ clientId: row.oauth_client_id }).catch(() => ({ error: true }));
    back(workspaceId, forgot.error ? 'revoked_app_other' : 'revoked');
  }
  back(workspaceId, 'revoked');
}

export async function addWebhook(workspaceId: string, _prev: ShowOnce, form: FormData): Promise<ShowOnce> {
  const { userId } = await requireWorkspaceAction(workspaceId, 'webhooks.manage');
  const events = form.getAll('event').map(String).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (!events.length) return { value: null, error: 'Tick at least one event.' };
  const checked = await checkWebhookUrl(String(form.get('url') ?? ''), (host) => lookup(host, { all: true, verbatim: true }));
  if ('error' in checked) return { value: null, error: checked.error };
  const secret = newWebhookSecret();
  if (practiceMode()) return { value: secret, error: null };
  if (!hasTokenKey()) return { value: null, error: 'This site cannot store secrets yet, so webhooks are off.' };
  const id = randomUUID();
  const { error } = await adminClient().rpc('webhook_endpoint_create', {
    p_actor: userId, p_workspace_id: workspaceId, p_id: id, p_url: checked.url, p_events: events,
    p_secret_ciphertext: seal(tokenKey(), secret, secretBinding(id)),
  });
  if (error) return { value: null, error: error.message === 'owner_only' ? OWNER_ONLY : /too_many_endpoints/.test(error.message) ? 'This business has 10 addresses. Remove one first.' : 'The address was not saved. Try again.' };
  revalidatePath(`/w/${workspaceId}/settings/api`);
  return { value: secret, error: null };
}

async function endpointAction(workspaceId: string, fn: string, idName: 'p_id' | 'p_delivery_id', id: string, ok: string) {
  const { userId } = await requireWorkspaceAction(workspaceId, 'webhooks.manage');
  if (!UUID.test(id)) back(workspaceId, 'failed');
  const { error } = await adminClient().rpc(fn, { p_actor: userId, p_workspace_id: workspaceId, [idName]: id });
  back(workspaceId, error ? (error.message === 'owner_only' ? 'owner_only' : 'failed') : ok);
}

export async function removeWebhook(workspaceId: string, endpointId: string) {
  await endpointAction(workspaceId, 'webhook_endpoint_remove', 'p_id', endpointId, 'removed');
}
export async function enableWebhook(workspaceId: string, endpointId: string) {
  await endpointAction(workspaceId, 'webhook_endpoint_enable', 'p_id', endpointId, 'enabled');
}
export async function testWebhook(workspaceId: string, endpointId: string) {
  await endpointAction(workspaceId, 'webhook_send_test', 'p_id', endpointId, 'test');
}
export async function redeliverWebhook(workspaceId: string, deliveryId: string) {
  await endpointAction(workspaceId, 'webhook_redeliver', 'p_delivery_id', deliveryId, 'redeliver');
}
