// Minimal XRPC over fetch. Lexicons: com.atproto.* in bluesky-social/atproto, app.bsky.* in bluesky-social/bsky
// (checked 2026-10-30, see docs/platforms/bluesky.md). Every call has a hard timeout well inside the engine's lease.

export const REQUEST_TIMEOUT_MS = 120_000;
export const PUBLIC_APPVIEW = 'https://public.api.bsky.app';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** An error response from a server: `error` is the lexicon error name, or 'HttpError' if the body had none. */
export class XrpcError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    message: string,
    readonly headers: Headers,
  ) {
    super(message || error);
    this.name = 'XrpcError';
  }
}

export interface XrpcTarget {
  serviceUrl: string;
  fetch: Fetch;
}

export interface XrpcCall {
  method?: 'GET' | 'POST';
  params?: Record<string, string | number | boolean | string[] | undefined>;
  json?: unknown;
  bytes?: { data: Uint8Array; mime: string };
  timeoutMs?: number;
}

export async function xrpc<T>(target: XrpcTarget, nsid: string, call: XrpcCall = {}): Promise<T> {
  const url = new URL(`/xrpc/${nsid}`, target.serviceUrl);
  for (const [k, v] of Object.entries(call.params ?? {})) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(one));
  }
  const headers: Record<string, string> = {};
  let body: RequestInit['body'];
  if (call.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(call.json);
  } else if (call.bytes) {
    headers['content-type'] = call.bytes.mime;
    body = call.bytes.data as Uint8Array<ArrayBuffer>; // the DOM typings only take ArrayBuffer-backed views
  }
  const res = await target.fetch(url.toString(), {
    method: call.method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body,
    signal: AbortSignal.timeout(call.timeoutMs ?? REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  if (!res.ok) {
    const b = (parsed ?? {}) as { error?: unknown; message?: unknown };
    throw new XrpcError(res.status, typeof b.error === 'string' ? b.error : 'HttpError', typeof b.message === 'string' ? b.message : '', res.headers);
  }
  return parsed as T;
}

/** Milliseconds to wait, from Retry-After (seconds or HTTP date) or the IETF draft's ratelimit-reset (epoch seconds). */
export function retryAfterMs(headers: Headers, now: number): number | undefined {
  const ra = headers.get('retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = Number(headers.get('ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    // Draft-02 allows either delta seconds or an epoch timestamp; values this large are epochs.
    return reset > 1_000_000_000 ? Math.max(0, reset * 1000 - now) : reset * 1000;
  }
  return undefined;
}
