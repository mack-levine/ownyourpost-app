import { z } from 'zod';

// Read lazily so `next build` works without secrets; each getter fails loudly at first use.
const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
});
const serverSchema = publicSchema.extend({
  SUPABASE_SECRET_KEY: z.string().min(1),
  APP_URL: z.url(),
});

export function publicEnv() {
  return publicSchema.parse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
}

export function serverEnv() {
  // APP_URL, else this deployment's own Vercel address. Never the staging fallback in brand.ts, which would
  // send another installation's links to staging. Sign-in links prefer engine_config app_url (appOrigin) and
  // use this value only when that setting can't be read.
  const vercelUrl = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined;
  return serverSchema.parse({ ...process.env, APP_URL: process.env.APP_URL || vercelUrl });
}
