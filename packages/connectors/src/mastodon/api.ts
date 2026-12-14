// Minimal client for a Mastodon server's REST API. Platform notes: docs/platforms/mastodon.md (2026-12-02).
// The server is the one in the account's handle; the web app hands in a fetch that only reaches public
// addresses, because the owner typed that server's name.
import type { Fetch } from '../bluesky/xrpc';
import { ApiError, kindForStatus, readBody, API_TIMEOUT_MS, retryAfterHeader, type Kind } from '../webapi';

export interface MastodonCall {
  method?: 'GET' | 'POST' | 'DELETE';
  token?: string;
  form?: URLSearchParams | FormData;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/** "https://<host>" for a server name, or null when it is not a plain public host name. */
export function mastodonOrigin(host: string): string | null {
  const h = host.trim().toLowerCase();
  if (h.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(h)) return null;
  return `https://${h}`;
}

/** The name and server in a handle like "pinehill@mastodon.social" (an @ in front is allowed). */
export function parseMastodonHandle(handle: string): { username: string; host: string; origin: string } | null {
  const m = /^@?([a-z0-9_]{1,30})@([^@\s/]+)$/i.exec(handle.trim());
  if (!m) return null;
  const origin = mastodonOrigin(m[2]!);
  return origin ? { username: m[1]!.toLowerCase(), host: new URL(origin).host, origin } : null;
}

function kindFor(status: number, message: string): Kind {
  if (status === 422 && /too large|too big|file size|exceeds/i.test(message)) return 'too_big';
  if (status === 404) return 'invalid'; // a missing status or media is not a missing account
  return kindForStatus(status);
}

/** Wait from Retry-After, or from X-RateLimit-Reset (an ISO time on Mastodon). */
function rateWait(headers: Headers, now: number): number | undefined {
  const ra = retryAfterHeader(headers, now);
  if (ra !== undefined) return ra;
  const reset = Date.parse(headers.get('x-ratelimit-reset') ?? '');
  return Number.isFinite(reset) ? Math.max(0, reset - now) : undefined;
}

export async function mastodonApi<T>(http: Fetch, origin: string, path: string, call: MastodonCall = {}, now = Date.now()): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { accept: 'application/json', ...call.headers };
  if (call.token) headers.authorization = `Bearer ${call.token}`;
  const res = await http(new URL(path, origin).toString(), {
    method: call.method ?? (call.form ? 'POST' : 'GET'),
    headers,
    ...(call.form ? { body: call.form } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(call.timeoutMs ?? API_TIMEOUT_MS),
  });
  const body = await readBody(res);
  if (!res.ok) {
    const b = (body ?? {}) as { error?: unknown; error_description?: unknown };
    const code = typeof b.error === 'string' ? b.error : `HTTP ${res.status}`;
    const message = typeof b.error_description === 'string' ? b.error_description : typeof b.error === 'string' ? b.error : '';
    throw new ApiError(res.status, res.status === 422 || res.status >= 500 ? String(res.status) : code, message, kindFor(res.status, message),
      res.status === 429 ? rateWait(res.headers, now) : undefined);
  }
  return { status: res.status, body: body as T };
}

/**
 * A server's own post length limit, from GET /api/v2/instance (configuration.statuses.max_characters), or null when the
 * server does not say. docs.joinmastodon.org/entities/Instance/, checked 2026-12-14.
 */
export async function mastodonMaxCharacters(http: Fetch, origin: string): Promise<number | null> {
  try {
    const { body } = await mastodonApi<{ configuration?: { statuses?: { max_characters?: unknown } } }>(http, origin, '/api/v2/instance', { timeoutMs: 10_000 });
    const n = body?.configuration?.statuses?.max_characters;
    return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 100_000 ? n : null;
  } catch {
    return null; // the default limit still applies
  }
}