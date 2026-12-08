// Encrypts an account's login tokens before they are stored (account_secrets, migration 0013).
// AES-256-GCM. The key lives only in the app's environment, never in the database. The account id is
// bound in as associated data, so a stored value can't be copied onto another account and still open.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const DERIVE_INFO = 'sentstamp/account-tokens/v1';

type Env = Record<string, string | undefined>;

/**
 * The 32-byte key. TOKEN_KEY (32 bytes, base64) if it is set. Otherwise a key derived from the app's
 * existing signing secret with HKDF, under a label of its own, so the two uses never share a key.
 * Changing either secret makes stored sign-ins unreadable: those accounts ask to be connected again.
 */
export function tokenKey(env: Env = process.env): Buffer {
  const own = (env.TOKEN_KEY ?? '').trim();
  if (own) {
    const key = Buffer.from(own, 'base64');
    if (key.length !== 32) throw new Error('TOKEN_KEY must be 32 bytes, base64-encoded');
    return key;
  }
  const secret = env.UPLOAD_SIGNING_SECRET ?? '';
  if (secret.length < 32) throw new Error('No key for account tokens: set TOKEN_KEY, or UPLOAD_SIGNING_SECRET of 32 characters or more');
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), DERIVE_INFO, 32));
}

export function hasTokenKey(env: Env = process.env): boolean {
  try {
    tokenKey(env);
    return true;
  } catch {
    return false;
  }
}

export function seal(key: Buffer, plaintext: string, boundTo: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(boundTo, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

/** Throws if the value was changed, was sealed with another key, or belongs to another account. */
export function open(key: Buffer, sealed: string, boundTo: string): string {
  const [version, iv, tag, body] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || body === undefined) throw new Error('unreadable token record');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(boundTo, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}
