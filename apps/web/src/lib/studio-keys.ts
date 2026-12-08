import 'server-only';
import {
  anthropicText, geminiText, openAiImages, pexelsStock, providersFromEnv, unsplashStock,
  type ProviderSet,
} from '@sentstamp/slideshow';
import { hasTokenKey, open, tokenKey } from '@/lib/token-box';
import { adminClient } from '@/lib/supabase/admin';

const PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type ModelProvider = (typeof PROVIDERS)[number];
export const isModelProvider = (v: string): v is ModelProvider => (PROVIDERS as readonly string[]).includes(v);

const bound = (workspaceId: string, provider: string) => `slideshow-key:${workspaceId}:${provider}`;

export async function modelKeyStatus(workspaceId: string): Promise<{ provider: ModelProvider; last4: string }[]> {
  const { data } = await adminClient().from('slideshow_model_keys').select('provider, last4').eq('workspace_id', workspaceId);
  return (data ?? []).flatMap((row) => isModelProvider(String(row.provider)) ? [{ provider: row.provider as ModelProvider, last4: String(row.last4) }] : []);
}

async function savedKey(workspaceId: string, provider: ModelProvider): Promise<string | null> {
  if (!hasTokenKey()) return null;
  const { data } = await adminClient().from('slideshow_model_keys').select('ciphertext').eq('workspace_id', workspaceId).eq('provider', provider).maybeSingle();
  if (!data?.ciphertext) return null;
  try {
    return open(tokenKey(), String(data.ciphertext), bound(workspaceId, provider));
  } catch {
    return null;
  }
}

/** Business keys win for the provider they name. Anything missing falls back to the server env. */
export async function studioProviders(workspaceId: string): Promise<ProviderSet> {
  const env = providersFromEnv();
  const [anthropic, openai, gemini] = await Promise.all([
    savedKey(workspaceId, 'anthropic'),
    savedKey(workspaceId, 'openai'),
    savedKey(workspaceId, 'gemini'),
  ]);
  const text = anthropic ? anthropicText({ apiKey: anthropic })
    : env.text
      ? env.text
      : gemini ? geminiText({ apiKey: gemini })
        : process.env.GEMINI_API_KEY ? geminiText({ apiKey: process.env.GEMINI_API_KEY })
          : null;
  const images = openai ? openAiImages({ apiKey: openai }) : env.images;
  const stock = env.stock ?? (process.env.UNSPLASH_ACCESS_KEY ? unsplashStock({ accessKey: process.env.UNSPLASH_ACCESS_KEY }) : process.env.PEXELS_API_KEY ? pexelsStock({ apiKey: process.env.PEXELS_API_KEY }) : null);
  return { text, stock, images };
}

export { bound as modelKeyBinding };
