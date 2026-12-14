// Minimal client for Pinterest's REST API v5. Platform notes: docs/platforms/pinterest.md (re-read 2026-12-14
// against the official OpenAPI spec 5.32.0).
import type { Fetch } from '../bluesky/xrpc';
import { ApiError, API_TIMEOUT_MS, kindForStatus, readBody, retryAfterHeader, type Kind } from '../webapi';

export const PINTEREST_API = 'https://api.pinterest.com/v5';

export interface PinterestCall {
  method?: 'GET' | 'POST' | 'DELETE';
  token: string;
  json?: unknown;
  query?: Record<string, string>;
  timeoutMs?: number;
}

function kindFor(status: number, message: string): Kind {
  // A board or Pin that is not there is about the post, not the account.
  if (status === 404) return 'invalid';
  if (status === 400 && /too large|file size/i.test(message)) return 'too_big';
  return kindForStatus(status);
}

/** Wait from Retry-After, or from x-ratelimit-reset (seconds until the window resets). */
function rateWait(headers: Headers, now: number): number | undefined {
  const ra = retryAfterHeader(headers, now);
  if (ra !== undefined) return ra;
  const reset = Number(headers.get('x-ratelimit-reset'));
  return Number.isFinite(reset) && reset >= 0 ? reset * 1000 : undefined;
}

export async function pinterestApi<T>(http: Fetch, path: string, call: PinterestCall, now = Date.now()): Promise<{ status: number; body: T }> {
  const url = new URL(`${PINTEREST_API}${path}`);
  for (const [k, v] of Object.entries(call.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${call.token}` };
  if (call.json !== undefined) headers['content-type'] = 'application/json';
  const res = await http(url.toString(), {
    method: call.method ?? (call.json !== undefined ? 'POST' : 'GET'),
    headers,
    ...(call.json !== undefined ? { body: JSON.stringify(call.json) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(call.timeoutMs ?? API_TIMEOUT_MS),
  });
  const body = await readBody(res);
  if (!res.ok) {
    const b = (body ?? {}) as { code?: unknown; message?: unknown };
    const message = typeof b.message === 'string' ? b.message : '';
    const code = typeof b.code === 'number' || typeof b.code === 'string' ? String(b.code) : `HTTP ${res.status}`;
    throw new ApiError(res.status, code, message, kindFor(res.status, message), res.status === 429 ? rateWait(res.headers, now) : undefined);
  }
  return { status: res.status, body: body as T };
}

export interface PinterestBoard { id: string; name: string }

/**
 * The account's boards, read live each time the composer opens. Only the chosen board's id is kept, on the
 * post, because Pinterest's guidelines do not allow storing data read from its API.
 */
// 8 pages of 250 (the spec's largest page) covers Pinterest's limit of 2,000 boards per account.
export async function listPinterestBoards(http: Fetch, token: string, maxPages = 8): Promise<PinterestBoard[]> {
  const out: PinterestBoard[] = [];
  let bookmark: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const query: Record<string, string> = { page_size: '250' };
    if (bookmark) query.bookmark = bookmark;
    const { body } = await pinterestApi<{ items?: { id?: unknown; name?: unknown }[]; bookmark?: string | null }>(http, '/boards', { token, query });
    for (const b of body?.items ?? []) {
      if (typeof b.id === 'string' && /^\d+$/.test(b.id) && typeof b.name === 'string') out.push({ id: b.id, name: b.name });
    }
    bookmark = body?.bookmark ?? null;
    if (!bookmark) break;
  }
  return out;
}
