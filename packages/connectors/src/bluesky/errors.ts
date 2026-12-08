// Bluesky error catalog: raw responses -> PlatformError with an owner sentence and one action.
// Error names come from the lexicons (checked 2026-10-30). Names a PDS returns for an expired access token on
// ordinary endpoints are not documented; we treat any 401, and ExpiredToken / InvalidToken anywhere, as "reconnect".
import type { PlatformError } from '../types';
import { retryAfterMs, XrpcError } from './xrpc';

/** Where in the publish flow the error happened. Only the create step can have posted. */
export type Phase = 'prepare' | 'create' | 'read';

const err = (
  cls: PlatformError['class'], code: string, ownerMessage: string, ownerAction: string, mayHavePublished: boolean,
  extra: Partial<PlatformError> = {},
): PlatformError => ({ class: cls, code: `bluesky.${code}`, ownerMessage, ownerAction, mayHavePublished, ...extra });

const AUTH_ERRORS = new Set(['ExpiredToken', 'InvalidToken', 'AuthRequired', 'AuthenticationRequired', 'AuthFactorTokenRequired']);
const ACCOUNT_ERRORS = new Set(['AccountTakedown', 'AccountDeactivated', 'AccountSuspended', 'AccountInactive']);
const MEDIA_HINT = /blob|image|video|mime|aspect|too large|size/i;

export function classifyBlueskyError(e: unknown, phase: Phase, now = Date.now()): PlatformError {
  if (!(e instanceof XrpcError)) {
    // Network failure or our own timeout. During the create call the post may exist.
    return phase === 'create'
      ? err('retryable', 'response_lost', 'Bluesky stopped responding after we sent the post, so it may already be up.', "Nothing to do; we're checking before we try again.", true)
      : err('retryable', 'network', "We couldn't reach Bluesky, so nothing was posted.", "Nothing to do; we'll try again shortly.", false);
  }
  const { status, error } = e;
  if (status === 429 || error === 'RateLimitExceeded') {
    const wait = retryAfterMs(e.headers, now);
    return err('retryable', 'rate_limited', 'Bluesky is limiting how fast this account can post right now.', "Nothing to do; we'll try again when the limit resets.", false,
      { platformCode: error, ...(wait !== undefined ? { retryAfterMs: wait } : {}) });
  }
  if (status === 401 || AUTH_ERRORS.has(error)) {
    return err('user_fixable', 'token_expired', 'Bluesky disconnected this account.', 'Reconnect it, then press Retry.', false, { platformCode: error, affectsAccount: true });
  }
  if (ACCOUNT_ERRORS.has(error)) {
    return err('user_fixable', 'account_restricted', 'Bluesky has restricted or deactivated this account.', 'Check the account in the Bluesky app, then press Retry.', false, { platformCode: error, affectsAccount: true });
  }
  if (status === 413 || error === 'BlobTooLarge' || (status === 400 && MEDIA_HINT.test(e.message))) {
    return err('system_fixable', 'media_out_of_spec', "Bluesky couldn't use the photo or video in this post as it was.", "Nothing to do; we'll convert it and try once more.", false, { platformCode: error });
  }
  if (status >= 500) {
    return phase === 'create'
      ? err('retryable', 'server_error_maybe_posted', "Bluesky had a server error. We're checking whether the post went up before trying again.", "Nothing to do; we'll update you in 10 minutes.", true, { platformCode: error })
      : err('retryable', 'server_error', "Bluesky had a temporary problem and didn't take the post.", "Nothing to do; we'll try again shortly.", false, { platformCode: error });
  }
  if (status === 400 && error === 'InvalidRequest') {
    return err('user_fixable', 'invalid_post', `Bluesky refused the post as written${e.message ? `: ${e.message}` : '.'}`, 'Edit the post, then press Retry.', false, { platformCode: error });
  }
  return err('permanent', 'unknown', `Bluesky refused the post with an error we don't recognize yet (${error}).`, 'Press Retry. If it fails again, contact support.', false, { platformCode: error });
}
