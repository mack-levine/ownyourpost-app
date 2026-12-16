'use server';

import { notFound, redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { isOperator, META_PROVIDERS, sealAppSecret, type MetaProvider } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { hasTokenKey } from '@/lib/token-box';

// Saves Own Your Post's Threads, Instagram or Facebook app ID and secret, from Meta's developer dashboard.
// Operators only: every business on this copy of Own Your Post signs in through this one app. The secret is
// encrypted before it is stored and is never shown again.
// Pinterest's app ID and secret, from Pinterest's developer site, are saved the same way.
export async function saveMetaApp(provider: MetaProvider | 'pinterest', form: FormData) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  if (!(provider in META_PROVIDERS) && provider !== 'pinterest') notFound();
  const back = (notice: string): never => redirect(`/setup?notice=${notice}&p=${provider}#${provider === 'pinterest' ? provider : META_PROVIDERS[provider].platform}`);
  const appId = String(form.get('app_id') ?? '').trim();
  const secret = String(form.get('app_secret') ?? '').trim();
  if (!/^[0-9]{5,25}$/.test(appId)) back('bad_app_id');
  if (!/^[A-Za-z0-9]{16,128}$/.test(secret)) back('bad_secret');
  // Until the app is Live, Facebook shows its posts only to people with a role on it, and says nothing.
  if (provider === 'facebook' && form.get('live') !== 'on') back('not_live');
  // Instagram's Unified login names a Login for Business configuration instead of listing permissions.
  const configId = String(form.get('config_id') ?? '').trim();
  if (provider === 'instagram' && !/^[0-9]{5,25}$/.test(configId)) back('bad_config_id');
  if (!hasTokenKey()) back('not_ready');
  const ciphertext = sealAppSecret(provider, secret);
  // Instagram's three values are saved together, so the app is never paired with another app's configuration.
  const { error } = provider === 'instagram'
    ? await adminClient().rpc('set_instagram_app', { p_actor: user.id, p_app_id: appId, p_ciphertext: ciphertext, p_config_id: configId })
    : await adminClient().rpc('set_platform_app', { p_actor: user.id, p_provider: provider, p_app_id: appId, p_ciphertext: ciphertext });
  back(error ? 'failed' : 'saved');
}

// Saves Own Your Post's Google OAuth client ID and secret for YouTube uploads. Operators only, like the Meta apps.
export async function saveYouTubeApp(form: FormData) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  const back = (notice: string): never => redirect(`/setup?notice=${notice}&p=youtube#youtube`);
  const clientId = String(form.get('app_id') ?? '').trim();
  const secret = String(form.get('app_secret') ?? '').trim();
  if (!/^[0-9]{5,30}-[a-z0-9]{10,64}\.apps\.googleusercontent\.com$/.test(clientId)) back('bad_client_id');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(secret)) back('bad_secret');
  if (!hasTokenKey()) back('not_ready');
  const { error } = await adminClient().rpc('set_youtube_app', { p_actor: user.id, p_client_id: clientId, p_ciphertext: sealAppSecret('youtube', secret) });
  back(error ? 'failed' : 'saved');
}

// Saves Own Your Post's X app client ID and secret, from X's developer console (OAuth 2.0, a Web App, so a
// confidential client). Operators only; the secret is encrypted before it is stored and never shown again.
export async function saveXApp(form: FormData) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  const back = (notice: string): never => redirect(`/setup?notice=${notice}&p=x#x`);
  const clientId = String(form.get('app_id') ?? '').trim();
  const secret = String(form.get('app_secret') ?? '').trim();
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(clientId)) back('bad_app_id');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(secret)) back('bad_secret');
  if (!hasTokenKey()) back('not_ready');
  const { error } = await adminClient().rpc('set_x_app', { p_actor: user.id, p_client_id: clientId, p_ciphertext: sealAppSecret('x', secret) });
  back(error ? 'failed' : 'saved');
}

// Saves Own Your Post's LinkedIn app client ID and secret, from LinkedIn's Developer Portal (Auth tab).
// Operators only; the secret is encrypted before it is stored and never shown again.
export async function saveLinkedInApp(form: FormData) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  const back = (notice: string): never => redirect(`/setup?notice=${notice}&p=linkedin#linkedin`);
  const clientId = String(form.get('app_id') ?? '').trim();
  const secret = String(form.get('app_secret') ?? '').trim();
  if (!/^[A-Za-z0-9]{8,40}$/.test(clientId)) back('bad_app_id');
  if (!/^[A-Za-z0-9_.=-]{8,128}$/.test(secret)) back('bad_secret');
  if (!hasTokenKey()) back('not_ready');
  const { error } = await adminClient().rpc('set_linkedin_app', { p_actor: user.id, p_client_id: clientId, p_ciphertext: sealAppSecret('linkedin', secret) });
  back(error ? 'failed' : 'saved');
}
