/**
 * Public name and addresses for this copy of the product.
 * The name is not final, and the owner does not use a custom domain yet.
 * Pages and the TikTok redirect read these values. They do not hardcode either.
 *
 * Origin, first match: APP_URL, then https://VERCEL_URL, then http://localhost:3000.
 * Media origin: MEDIA_PUBLIC_BASE_URL, or the same origin.
 * Support address: SUPPORT_EMAIL, or empty (pages then say the address is not set yet).
 * Source code address: NEXT_PUBLIC_SOURCE_URL, or this project's public repository. AGPL-3.0 asks a copy that
 * people use over the network to offer them its source, so a changed copy should point this at its own code.
 * Directory listing: DIRECTORY_URL, or empty (no footer link). This copy's own page in an MCP directory.
 */

export const DEFAULT_PUBLIC_ORIGIN = 'http://localhost:3000';

const DEFAULT_NAME = 'Own Your Post';
const DEFAULT_SOURCE_URL = 'https://github.com/mack-levine/ownyourpost-app';

export interface Brand {
  name: string;
  origin: string;
  mediaOrigin: string;
  supportEmail: string;
  sourceUrl: string;
  directoryUrl: string;
}

function trimOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function publicOrigin(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): string {
  const app = trimOrigin(env.APP_URL ?? '');
  if (app) return app;
  const vercel = trimOrigin(env.VERCEL_URL ?? '').replace(/^https?:\/\//, '');
  if (vercel) return `https://${vercel}`;
  return DEFAULT_PUBLIC_ORIGIN;
}

export function brand(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): Brand {
  const origin = publicOrigin(env);
  const media = trimOrigin(env.MEDIA_PUBLIC_BASE_URL ?? '');
  const support = (env.SUPPORT_EMAIL ?? env.NEXT_PUBLIC_SUPPORT_EMAIL ?? '').trim();
  return {
    name: (env.NEXT_PUBLIC_BRAND_NAME ?? '').trim() || DEFAULT_NAME,
    origin,
    mediaOrigin: media || origin,
    supportEmail: support,
    sourceUrl: trimOrigin(env.NEXT_PUBLIC_SOURCE_URL ?? '') || DEFAULT_SOURCE_URL,
    directoryUrl: (env.DIRECTORY_URL ?? '').trim(),
  };
}
