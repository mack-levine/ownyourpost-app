// The `state` value for a platform sign-in (Threads, Facebook). It says which account the sign-in is
// for and who started it, and it is signed so the platform's redirect can't be pointed at another
// account. A matching nonce in a cookie ties the redirect back to the browser that started it.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const INFO = 'sentstamp/oauth-state/v1';
export const STATE_TTL_MS = 10 * 60_000;
export const STATE_COOKIE = 'ss_connect';

export interface ConnectState {
  provider: string;
  workspaceId: string;
  accountId: string;
  userId: string;
  nonce: string;
  expiresAt: number;
  /** Where the sign-in returns to: 'link' for the Link accounts screen; otherwise the business's Accounts page. Signed with the rest. */
  back?: 'link';
}

const signingKey = (tokenKey: Buffer) => Buffer.from(hkdfSync('sha256', tokenKey, Buffer.alloc(0), INFO, 32));
const sign = (key: Buffer, body: string) => createHmac('sha256', key).update(body).digest('base64url');

export const newNonce = () => randomBytes(18).toString('base64url');

/** A PKCE code verifier (43 characters) tied to the sign-in's nonce, so nothing extra is stored and only this server can work it out. */
export const pkceVerifier = (tokenKey: Buffer, nonce: string) => createHmac('sha256', signingKey(tokenKey)).update(`pkce:${nonce}`).digest('base64url');

export function sealState(tokenKey: Buffer, s: ConnectState): string {
  const body = Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
  return `${body}.${sign(signingKey(tokenKey), body)}`;
}

/** The state, or null if it was changed, has expired, or does not match this browser's nonce. */
export function openState(tokenKey: Buffer, value: string | null, cookieNonce: string | undefined, now = Date.now()): ConnectState | null {
  const [body, sig, extra] = (value ?? '').split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(signingKey(tokenKey), body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  let s: ConnectState;
  try {
    s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ConnectState;
  } catch {
    return null;
  }
  const strings = [s.provider, s.workspaceId, s.accountId, s.userId, s.nonce];
  if (!strings.every((x) => typeof x === 'string' && x.length > 0) || typeof s.expiresAt !== 'number') return null;
  if (s.expiresAt < now) return null;
  const a = Buffer.from(s.nonce);
  const b = Buffer.from(cookieNonce ?? '');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return s;
}
