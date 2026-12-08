import { createHmac, timingSafeEqual } from 'node:crypto';
import { brand } from './brand';

/** Origin TikTok is allowed to fetch, with no trailing slash. MEDIA_PUBLIC_BASE_URL, else the public site origin. */
export function mediaPublicBase(env: NodeJS.ProcessEnv = process.env): string {
  return brand(env).mediaOrigin;
}

// The 'media.' prefix keeps a picture link from ever matching an upload ticket signed with the same key.
function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/**
 * A URL on MEDIA_PUBLIC_BASE_URL that streams one object. TikTok can verify that prefix.
 * The signature expires; the route checks it and does not redirect.
 */
export function publicMediaUrl(base: string, key: string, secret: string, nowMs: number, ttlSec = 3600): string {
  const exp = Math.floor(nowMs / 1000) + ttlSec;
  const payload = `media.${exp}.${key}`;
  const url = new URL('/api/media/tiktok', base.endsWith('/') ? base : `${base}/`);
  url.searchParams.set('k', key);
  url.searchParams.set('e', String(exp));
  url.searchParams.set('s', sign(secret, payload));
  return url.toString();
}

export function verifyMediaTicket(key: string, exp: string, sig: string, secret: string, nowMs: number): boolean {
  if (!key || key.includes('..') || key.startsWith('/') || !/^\d+$/.test(exp) || !sig) return false;
  const expSec = Number(exp);
  if (!Number.isFinite(expSec) || expSec * 1000 < nowMs) return false;
  if (secret.length < 32) return false;
  const expected = sign(secret, `media.${exp}.${key}`);
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
