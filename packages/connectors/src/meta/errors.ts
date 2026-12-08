// Error catalog for Meta's Graph-style APIs: Meta's answer -> PlatformError with an owner sentence and one
// action. Threads documents no error codes of its own (docs/platforms/threads.md, 2026-11-10), so it uses the
// general Graph API codes. Instagram's publishing subcodes (22070xx, docs/platforms/instagram.md, 2026-12-02)
// are read first. Anything else falls through to "unknown" with Meta's code kept for us to read.
import { retryAfterMs } from '../bluesky/xrpc';
import type { PlatformError } from '../types';
import { GraphError } from './graph';

/** Where in the publish flow the error happened. Only the publish step can have posted. */
export type MetaPhase = 'prepare' | 'publish' | 'read';

export interface MetaWho { prefix: 'threads' | 'instagram' | 'facebook_page'; label: string }

// Instagram content publishing subcodes that mean something other than "the post is wrong".
const IG_SPAM = 2207051;
const IG_DAILY_LIMIT = 2207042;
const IG_RESTRICTED = 2207050;
/** The container is not ready, has run out, or Instagram could not fetch the file. Nothing was posted. */
const IG_TRY_AGAIN = new Set([2207027, 2207020, 2207008, 2207006, 2207003, 2207052]);

const RATE_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002, 80006]);
const PERMISSION_CODES = new Set([3, 10]);

export function classifyMetaError(e: unknown, phase: MetaPhase, who: MetaWho, now = Date.now()): PlatformError {
  const { label } = who;
  const err = (
    cls: PlatformError['class'], code: string, ownerMessage: string, ownerAction: string, mayHavePublished: boolean,
    extra: Partial<PlatformError> = {},
  ): PlatformError => ({ class: cls, code: `${who.prefix}.${code}`, ownerMessage, ownerAction, mayHavePublished, ...extra });

  if (!(e instanceof GraphError)) {
    return phase === 'publish'
      ? err('retryable', 'response_lost', `${label} stopped responding after we sent the post, so it may already be up.`, "Nothing to do; we're checking before we try again.", true)
      : err('retryable', 'network', `We couldn't reach ${label}, so nothing was posted.`, "Nothing to do; we'll try again shortly.", false);
  }
  const { status, code } = e;
  const platformCode = code === null ? e.type : e.subcode === null ? String(code) : `${code}/${e.subcode}`;

  if (who.prefix === 'instagram' && e.subcode !== null) {
    if (e.subcode === IG_SPAM) {
      return err('policy_hold', 'blocked', `${label} has temporarily blocked this account from posting.`, `Check the account in ${label}. We'll hold the post until you press Retry.`, false, { platformCode, affectsAccount: true });
    }
    if (e.subcode === IG_DAILY_LIMIT) {
      return err('retryable', 'quota_exceeded', `${label} says this account has used up today's posts.`, "Nothing to do; we'll post it when the limit resets.", false, { platformCode });
    }
    if (e.subcode === IG_RESTRICTED) {
      return err('user_fixable', 'restricted', `${label} has restricted this account.`, `Open the ${label} app, do what it asks, then press Retry.`, false, { platformCode, affectsAccount: true });
    }
    if (IG_TRY_AGAIN.has(e.subcode)) {
      return err('retryable', 'not_ready', `${label} was not ready to post this yet, so nothing was posted.`, "Nothing to do; we'll try again shortly.", false, { platformCode });
    }
  }
  if (code === 190 || code === 102 || status === 401) {
    return err('user_fixable', 'token_expired', `${label} disconnected this account.`, 'Connect it again, then press Retry.', false, { platformCode, affectsAccount: true });
  }
  if ((code !== null && (PERMISSION_CODES.has(code) || (code >= 200 && code <= 299)))) {
    return err('user_fixable', 'permission_missing', `${label} says Own Your Post is not allowed to post to this account.`, 'Connect it again and allow posting, then press Retry.', false, { platformCode, affectsAccount: true });
  }
  if (status === 429 || (code !== null && RATE_CODES.has(code))) {
    const wait = retryAfterMs(e.headers, now);
    return err('retryable', 'rate_limited', `${label} is limiting how fast this account can post right now.`, "Nothing to do; we'll try again when the limit resets.", false,
      { platformCode, ...(wait !== undefined ? { retryAfterMs: wait } : {}) });
  }
  if (code === 368) {
    return err('policy_hold', 'blocked', `${label} has temporarily blocked this account from posting.`, `Check the account in ${label}. We'll hold the post until you press Retry.`, false, { platformCode, affectsAccount: true });
  }
  if (code === 506) {
    // "Duplicate status message": the same words went up moments ago, most likely our own earlier try.
    return err('retryable', 'duplicate', `${label} says this exact post is already up.`, "Nothing to do; we're checking for it.", true, { platformCode });
  }
  if (status >= 500 || e.transient || code === 1 || code === 2) {
    return phase === 'publish'
      ? err('retryable', 'server_error_maybe_posted', `${label} had a server error. We're checking whether the post went up before trying again.`, "Nothing to do; we'll update you in 10 minutes.", true, { platformCode })
      : err('retryable', 'server_error', `${label} had a temporary problem and didn't take the post.`, "Nothing to do; we'll try again shortly.", false, { platformCode });
  }
  if (code === 100 || status === 400) {
    return err('user_fixable', 'invalid_post', `${label} refused the post as written${e.message ? `: ${e.message}` : '.'}`, 'Edit the post, then press Retry.', false, { platformCode });
  }
  return err('permanent', 'unknown', `${label} refused the post with an error we don't recognize yet (${platformCode}).`, 'Press Retry. If it fails again, contact support.', false, { platformCode });
}
