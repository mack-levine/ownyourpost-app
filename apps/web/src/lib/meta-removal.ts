// What happens when someone removes Own Your Post inside Threads, Instagram or Facebook, or asks Meta to have their data deleted.
// Meta calls us with a `signed_request`: "<signature>.<payload>", both base64url, signed with our app
// secret (HMAC-SHA256). We then forget that person's saved sign-in on that platform.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { open } from './token-box';

/** The user id the request is about, or null if the signature is not ours. */
export function signedRequestUser(appSecret: string, signedRequest: string | null): string | null {
  const [sig, payload, extra] = (signedRequest ?? '').split('.');
  if (!sig || !payload || extra !== undefined) return null;
  const want = createHmac('sha256', appSecret).update(payload).digest();
  const got = Buffer.from(sig, 'base64url');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const text = Buffer.from(payload, 'base64url').toString('utf8');
  if (!/"algorithm"\s*:\s*"HMAC-SHA256"/i.test(text)) return null;
  // Read as text: the id is a number too large for JSON.parse to keep exact.
  return /"user_id"\s*:\s*"?(\d{1,30})"?/.exec(text)?.[1] ?? null;
}

export interface RemovalStore {
  /** Every account on the platform with its sealed tokens. */
  secrets(): Promise<{ accountId: string; ciphertext: string }[]>;
  /** Deletes that sign-in if it is still the saved one. False when it has been replaced since. */
  forget(accountId: string, ciphertext: string): Promise<boolean>;
}

const PASSES = 4;

/**
 * Deletes the saved sign-in of every account that belongs to this person. Returns how many. A sign-in that
 * changed between reading and deleting (renewed, or connected again) is read afresh: if it is still this
 * person's it goes too, and if it is someone else's it stays. Throws rather than confirm a deletion it could not finish.
 */
export async function forgetMetaUser(store: RemovalStore, key: Buffer, metaUserId: string): Promise<number> {
  let n = 0;
  for (let pass = 0; pass < PASSES; pass++) {
    let changed = false;
    for (const row of await store.secrets()) {
      let t: { userId?: unknown; appScopedId?: unknown } | null;
      try {
        t = JSON.parse(open(key, row.ciphertext, row.accountId)) as typeof t;
      } catch {
        continue;
      }
      // Instagram has two ids for one person, and Meta does not say which one a request carries.
      if (t?.userId !== metaUserId && t?.appScopedId !== metaUserId) continue;
      if (await store.forget(row.accountId, row.ciphertext)) n++;
      else changed = true;
    }
    if (!changed) return n;
  }
  throw new Error('a saved sign-in kept changing while it was being deleted');
}
