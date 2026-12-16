import 'server-only';
import { serverEnv } from '@/lib/env';
import { adminClient } from '@/lib/supabase/admin';
import { open, seal, tokenKey } from '@/lib/token-box';

// Own Your Post's own app credentials for platform sign-ins (table platform_apps, migration 0014).
// Threads, Instagram and Facebook each have their own ID and secret, even inside one Meta app. The secret is
// encrypted with the same key as account tokens.
export type MetaProvider = 'threads' | 'instagram' | 'facebook';
export type Provider = MetaProvider | 'tiktok' | 'mastodon' | 'youtube' | 'pinterest' | 'x' | 'linkedin';

/** Each Meta sign-in: the platform its accounts are on, and its name. */
export const META_PROVIDERS: Record<MetaProvider, { platform: 'threads' | 'instagram' | 'facebook_page'; label: string }> = {
  threads: { platform: 'threads', label: 'Threads' },
  instagram: { platform: 'instagram', label: 'Instagram' },
  facebook: { platform: 'facebook_page', label: 'Facebook' },
};
export const metaProviderFor = (platform: string): MetaProvider | null =>
  (Object.keys(META_PROVIDERS) as MetaProvider[]).find((p) => META_PROVIDERS[p].platform === platform) ?? null;

const boundTo = (provider: Provider) => `platform_app:${provider}`;

export const sealAppSecret = (provider: Provider, secret: string) => seal(tokenKey(), secret, boundTo(provider));

/**
 * The app's ID and secret, and for Instagram the Login for Business configuration's ID (Meta's Unified
 * login names the configuration instead of listing permissions; migration 0045).
 */
export async function platformApp(provider: Provider): Promise<{ appId: string; appSecret: string; configId?: string } | null> {
  const { data, error } = await adminClient().rpc('engine_platform_app', { p_provider: provider });
  if (error) throw new Error(`engine_platform_app: ${error.code}`);
  const row = data as { app_id: string; secret_ciphertext: string; config_id?: string | null } | null;
  if (!row) return null;
  try {
    return { appId: row.app_id, appSecret: open(tokenKey(), row.secret_ciphertext, boundTo(provider)), ...(row.config_id ? { configId: row.config_id } : {}) };
  } catch {
    return null; // sealed with another key: it has to be entered again
  }
}

/** The app ID only, for showing whether sign-in is set up. Instagram counts only with its configuration ID too. */
export async function platformAppId(provider: Provider): Promise<string | null> {
  const { data } = await adminClient().from('platform_apps').select('app_id, config_id').eq('provider', provider).maybeSingle();
  if (provider === 'instagram' && !data?.config_id) return null;
  return (data?.app_id as string | undefined) ?? null;
}

/** The Meta platforms whose sign-in is set up on this site. */
export async function metaReady(): Promise<Set<string>> {
  const { data } = await adminClient().from('platform_apps').select('provider, config_id').in('provider', Object.keys(META_PROVIDERS));
  // Instagram's sign-in cannot start without the configuration's ID.
  return new Set((data ?? []).filter((r) => r.provider !== 'instagram' || r.config_id)
    .map((r) => META_PROVIDERS[r.provider as MetaProvider].platform as string));
}

export async function isOperator(userId: string): Promise<boolean> {
  const { data } = await adminClient().rpc('is_operator', { p_user: userId });
  return data === true;
}

/**
 * The address people use for this copy of Own Your Post, without a trailing slash. A platform sign-in comes
 * back to this address and no other, so it is the one the scheduler already calls (engine_config
 * app_url), not the per-deployment address a preview build has.
 */
export async function appOrigin(): Promise<string> {
  const { data } = await adminClient().from('engine_config').select('value').eq('key', 'app_url').maybeSingle();
  const url = (data?.value as string | undefined) || serverEnv().APP_URL;
  return new URL(url).origin;
}

export const callbackUrl = (origin: string, provider: Provider) => `${origin}/api/connect/${provider}/callback`;
