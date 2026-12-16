// Pieces shared by the Mastodon, Telegram, Discord and Slack connectors: one error type, the owner-facing
// sentences for each kind of failure, and reading a photo or video from its signed address.
// Nothing here logs a request address: Telegram's and Discord's carry their secret in the path.
import type { Fetch } from './bluesky/xrpc';
import type { PlatformError, Rendition } from './types';

/** Where in the publish flow a failure happened. Only the step that makes the post can have posted. */
export type ApiPhase = 'prepare' | 'publish' | 'read';

/** What a platform's refusal means for the owner. Each connector maps its own codes to one of these. */
export type Kind =
  | 'auth'        // the saved sign-in no longer works
  | 'gone'        // the channel, chat or webhook Own Your Post publishes to is gone
  | 'permission'  // signed in, but not allowed to post there
  | 'rate'        // slow down
  | 'server'      // the platform's own trouble
  | 'invalid'     // the post as written was refused
  | 'too_big'     // a file was too large
  | 'unknown';

export interface Who { prefix: 'mastodon' | 'telegram' | 'discord' | 'slack' | 'pinterest' | 'x' | 'linkedin'; label: string }

/** A refusal from a platform. `code` is the platform's own (an error name or number), kept for us to read. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly kind: Kind,
    readonly retryAfterMs?: number,
  ) {
    // A platform's own text is shown to the owner; anything long enough to be a token is blanked first.
    super(message.replace(/[A-Za-z0-9_:-]{24,}/g, '…').slice(0, 300) || code || `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

/**
 * A request that certainly never reached the platform (its name did not resolve to a public address, or no
 * connection was made). A fetch throws it so a failure in the posting step is not taken for "may have posted".
 */
export class NotSent extends Error {
  constructor(message: string) { super(message); this.name = 'NotSent'; }
}

/** The answer's body as JSON, or undefined when it is not JSON. */
export async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try { return JSON.parse(text) as unknown; } catch { return undefined; }
}

export const API_TIMEOUT_MS = 60_000;
/** Own Your Post's own upload limit is 50 MB; nothing larger is read into memory. */
const MEDIA_READ_CAP = 60_000_000;

/** Reads one photo or video from its signed address. Throws a plain Error, which means "nothing was posted". */
export async function readMedia(http: Fetch, m: Rendition, timeoutMs = 120_000): Promise<Blob> {
  const res = await http(m.url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`could not read ${m.specKey}: HTTP ${res.status}`);
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > MEDIA_READ_CAP) throw new Error(`${m.specKey} is too large to send`);
  const data = await res.arrayBuffer();
  if (data.byteLength > MEDIA_READ_CAP) throw new Error(`${m.specKey} is too large to send`);
  return new Blob([data], { type: m.mime });
}

/** A file name for an upload, from the asset and its type. */
export function fileName(m: Rendition, i: number): string {
  const ext: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  };
  return `sentstamp-${i + 1}.${ext[m.mime] ?? 'bin'}`;
}

/** Retry-After as milliseconds: seconds, or an HTTP date. */
export function retryAfterHeader(headers: Headers, now: number): number | undefined {
  const ra = headers.get('retry-after');
  if (!ra) return undefined;
  const secs = Number(ra);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(ra);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** The owner's sentence and one action for a failure, by kind. */
export function platformError(e: unknown, phase: ApiPhase, who: Who): PlatformError {
  const { label } = who;
  const err = (cls: PlatformError['class'], code: string, ownerMessage: string, ownerAction: string, mayHavePublished: boolean, extra: Partial<PlatformError> = {}): PlatformError =>
    ({ class: cls, code: `${who.prefix}.${code}`, ownerMessage, ownerAction, mayHavePublished, ...extra });

  if (!(e instanceof ApiError)) {
    return phase === 'publish' && !(e instanceof NotSent)
      ? err('retryable', 'response_lost', `${label} stopped responding after we sent the post, so it may already be up.`, 'Check the channel, then press Retry only if it is not there.', true)
      : err('retryable', 'network', `We couldn't reach ${label}, so nothing was posted.`, "Nothing to do; we'll try again shortly.", false);
  }
  const platformCode = e.code || String(e.status);
  const said = e.message && e.message !== e.code ? `: ${e.message}` : '.';
  switch (e.kind) {
    case 'auth':
      return err('user_fixable', 'token_expired', `${label} no longer accepts Own Your Post's saved connection for this account.`, 'Connect it again, then press Retry.', false, { platformCode, affectsAccount: true });
    case 'gone':
      return err('user_fixable', 'destination_gone', `${label} says the place Own Your Post publishes to is gone${said}`, 'Connect it again, then press Retry.', false, { platformCode, affectsAccount: true });
    case 'permission':
      return err('user_fixable', 'permission_missing', `${label} says Own Your Post is not allowed to post there${said}`, 'Give it the right to post, or connect it again, then press Retry.', false, { platformCode, affectsAccount: true });
    case 'rate':
      return err('retryable', 'rate_limited', `${label} is limiting how fast Own Your Post can post right now.`, "Nothing to do; we'll try again when the limit resets.", false,
        { platformCode, ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}) });
    case 'server':
      return phase === 'publish'
        ? err('retryable', 'server_error_maybe_posted', `${label} had a server error after we sent the post, so it may already be up.`, 'Check the channel, then press Retry only if it is not there.', true, { platformCode })
        : err('retryable', 'server_error', `${label} had a temporary problem and didn't take the post.`, "Nothing to do; we'll try again shortly.", false, { platformCode });
    case 'too_big':
      return err('user_fixable', 'file_too_big', `A photo or video is too large for ${label}${said}`, 'Use a smaller file, then press Retry.', false, { platformCode });
    case 'invalid':
      return err('user_fixable', 'invalid_post', `${label} refused the post as written${said}`, 'Edit the post, then press Retry.', false, { platformCode });
    default:
      return err('permanent', 'unknown', `${label} refused the post with an error we don't recognize yet (${platformCode}).`, 'Press Retry. If it fails again, contact support.', false, { platformCode });
  }
}

/** A refusal Own Your Post makes itself before anything is sent. */
export function refusal(who: Who, code: string, ownerMessage: string, ownerAction: string): PlatformError {
  return { class: 'user_fixable', code: `${who.prefix}.${code}`, ownerMessage, ownerAction, mayHavePublished: false };
}

/** Kind for a plain HTTP status, when the body says nothing more useful. */
export function kindForStatus(status: number): Kind {
  if (status === 401) return 'auth';
  if (status === 403) return 'permission';
  if (status === 404) return 'gone';
  if (status === 413) return 'too_big';
  if (status === 429) return 'rate';
  if (status >= 500) return 'server';
  if (status >= 400) return 'invalid';
  return 'unknown';
}
