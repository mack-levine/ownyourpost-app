// Minimal client for Meta's Graph-style APIs: Threads, Instagram and Facebook Pages.
// Platform notes: docs/platforms/threads.md (2026-11-10), instagram.md and facebook-pages.md (2026-12-02).
// The access token travels in the form body on writes and in the query on reads, as Meta's examples do.
// Nothing here logs a URL, because a read URL carries the token.
import type { Fetch } from '../bluesky/xrpc';

export const THREADS_GRAPH = 'https://graph.threads.com';
export const THREADS_VERSION = 'v1.0';
export const INSTAGRAM_GRAPH = 'https://graph.instagram.com';
export const FACEBOOK_GRAPH = 'https://graph.facebook.com';
/** One version for Instagram and Facebook: the latest on 2026-12-02. */
export const META_VERSION = 'v27.0';
export const GRAPH_TIMEOUT_MS = 30_000;

/** An error answer from Meta. `code` and `subcode` are Meta's numbers, null when the body had none. */
export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | null,
    readonly subcode: number | null,
    readonly type: string,
    message: string,
    readonly transient: boolean,
    readonly headers: Headers,
  ) {
    super(message || type || `HTTP ${status}`);
    this.name = 'GraphError';
  }
}

export interface GraphCall {
  method?: 'GET' | 'POST' | 'DELETE';
  params?: Record<string, string | number | boolean | undefined>;
  token?: string;
  timeoutMs?: number;
}

export async function graph<T>(http: Fetch, base: string, path: string, call: GraphCall = {}): Promise<T> {
  const method = call.method ?? 'GET';
  const url = new URL(path, base);
  const fields = new URLSearchParams();
  for (const [k, v] of Object.entries(call.params ?? {})) if (v !== undefined) fields.set(k, String(v));
  if (call.token) fields.set('access_token', call.token);

  const init: RequestInit = { method, signal: AbortSignal.timeout(call.timeoutMs ?? GRAPH_TIMEOUT_MS) };
  if (method === 'POST') {
    init.headers = { 'content-type': 'application/x-www-form-urlencoded' };
    init.body = fields.toString();
  } else {
    for (const [k, v] of fields) url.searchParams.set(k, v);
  }
  const res = await http(url.toString(), init);
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  const e = (parsed as { error?: unknown } | undefined)?.error;
  // Meta sometimes answers 200 with an error object, and the token endpoints answer errors as flat objects.
  if (!res.ok || (e && typeof e === 'object')) {
    const o = (e && typeof e === 'object' ? e : parsed ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    throw new GraphError(
      res.status,
      num(o.code) ?? num(o.error_code),
      num(o.error_subcode),
      typeof o.type === 'string' ? o.type : typeof o.error_type === 'string' ? o.error_type : 'HttpError',
      typeof o.message === 'string' ? o.message : typeof o.error_message === 'string' ? o.error_message : '',
      o.is_transient === true,
      res.headers,
    );
  }
  return parsed as T;
}
