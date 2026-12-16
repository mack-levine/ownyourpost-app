import 'server-only';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { UrlRefused, type FetchLike } from '@sentstamp/slideshow';
import { publicAddress } from './public-address';

/** safePost's beforeSend said no: nothing was sent. */
export class SendCancelled extends Error {
  constructor() { super('Not sent.'); this.name = 'SendCancelled'; }
}

// Fetches an address the owner (or a research result) supplied, without reaching Own Your Post's own
// network. The host name is looked up first and refused if any of its addresses is private,
// loopback, link-local or otherwise not on the public internet; the connection is then made to that
// checked address, so a second lookup cannot swap in a private one. The whole request, body
// included, has a deadline and a size cap, and stops reading the moment either is passed.

function beforeDeadline<T>(work: Promise<T>, deadline: number, signal?: AbortSignal): Promise<T> {
  work.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const late = () => reject(new UrlRefused('The page took too long to answer.'));
    if (signal?.aborted || deadline <= Date.now()) { late(); return; }
    const timer = setTimeout(late, deadline - Date.now());
    signal?.addEventListener('abort', late, { once: true });
    work.then(resolve, reject).finally(() => { clearTimeout(timer); signal?.removeEventListener('abort', late); });
  });
}

export interface SafeResponse { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

/** One GET to an http(s) address whose every resolved address is public. No redirects are followed. */
export async function safeGet(url: URL, opts: { maxBytes: number; deadline: number; accept?: string; signal?: AbortSignal }): Promise<SafeResponse> {
  return safeRequest(url, { ...opts, method: 'GET', headers: { accept: opts.accept ?? '*/*', 'user-agent': 'OwnYourPostSlideshow/1.0' } });
}

/**
 * One POST to an https address whose every resolved address is public, under the same rules as safeGet:
 * the checked address is the one connected to, no redirects are followed, and the answer is cut off at
 * maxBytes. Webhooks go out through this, so nobody can point one at Own Your Post's own network.
 * beforeSend, when given, is asked after the address is looked up and right before the request opens; if it
 * answers false (or fails), nothing is sent and SendCancelled is thrown.
 */
export async function safePost(url: URL, opts: {
  body: string; headers: Record<string, string>; maxBytes: number; deadline: number; signal?: AbortSignal; beforeSend?: () => Promise<boolean>;
}): Promise<SafeResponse> {
  if (url.protocol !== 'https:') throw new UrlRefused('Use an https address.');
  return safeRequest(url, {
    method: 'POST', maxBytes: opts.maxBytes, deadline: opts.deadline, ...(opts.signal ? { signal: opts.signal } : {}), body: opts.body,
    ...(opts.beforeSend ? { beforeSend: opts.beforeSend } : {}),
    headers: { 'user-agent': 'OwnYourPostWebhooks/1.0', ...opts.headers, 'content-length': String(Buffer.byteLength(opts.body)) },
  });
}

async function safeRequest(url: URL, opts: {
  method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; maxBytes: number; deadline: number; signal?: AbortSignal;
  beforeSend?: () => Promise<boolean>;
}): Promise<SafeResponse> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UrlRefused('Use an http or https address.');
  if (url.username || url.password) throw new UrlRefused('Take the username and password out of the address.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let address: string;
  let family: number;
  if (isIP(host)) {
    address = host;
    family = isIP(host);
  } else {
    let found: { address: string; family: number }[];
    try {
      found = await beforeDeadline(lookup(host, { all: true, verbatim: true }), opts.deadline, opts.signal);
    } catch (e) {
      if (e instanceof UrlRefused) throw e;
      throw new UrlRefused('That address could not be found.');
    }
    if (!found.length || found.some((a) => !publicAddress(a.address))) throw new UrlRefused('That address is not a public page.');
    address = found[0]!.address;
    family = found[0]!.family;
  }
  if (!publicAddress(address)) throw new UrlRefused('That address is not a public page.');
  if (opts.beforeSend) {
    let go: boolean;
    try { go = await beforeDeadline(opts.beforeSend(), opts.deadline, opts.signal); } catch { go = false; }
    if (!go) throw new SendCancelled();
  }
  const remaining = opts.deadline - Date.now();
  if (remaining <= 0) throw new UrlRefused('The page took too long to answer.');

  const pinned = ((_name: string, options: { all?: boolean } | undefined, cb: (...args: unknown[]) => void) => {
    if (options?.all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  }) as unknown as LookupFunction;

  return await new Promise<SafeResponse>((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (err: Error | null, value?: SafeResponse) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value!);
    };
    const req = mod.request(url, {
      method: opts.method,
      lookup: pinned,
      headers: opts.headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > opts.maxBytes) {
          req.destroy();
          finish(new UrlRefused('That file is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => finish(null, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', (e) => finish(e));
    });
    const onAbort = () => { req.destroy(); finish(new UrlRefused('The page took too long to answer.')); };
    const timer = setTimeout(onAbort, remaining);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (e) => finish(e));
    req.end(opts.body);
  });
}

/** A FetchLike for importProductUrl: each hop is checked and pinned, with one deadline for the whole import. */
export function guardedPageFetch(opts: { maxBytes: number; totalMs: number }): FetchLike {
  const deadline = Date.now() + opts.totalMs;
  return async (raw, init) => {
    const res = await safeGet(new URL(raw), { maxBytes: opts.maxBytes, deadline, accept: init?.headers?.accept ?? 'text/html', ...(init?.signal ? { signal: init.signal } : {}) });
    return {
      status: res.status,
      headers: { get: (name: string) => { const v = res.headers[name.toLowerCase()]; return Array.isArray(v) ? (v[0] ?? null) : (v ?? null); } },
      text: async () => res.body.toString('utf8'),
    };
  };
}

/** Downloads one picture: no redirects, an image type, between 32 bytes and maxBytes. */
export async function safeImage(raw: string, opts: { maxBytes: number; totalMs: number }): Promise<{ bytes: Uint8Array; mime: string } | null> {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  try {
    const res = await safeGet(url, { maxBytes: opts.maxBytes, deadline: Date.now() + opts.totalMs, accept: 'image/*' });
    if (res.status < 200 || res.status >= 300) return null;
    const type = res.headers['content-type'];
    const mime = (Array.isArray(type) ? type[0] : type)?.split(';')[0]?.trim() ?? '';
    if (!mime.startsWith('image/') || res.body.length < 32) return null;
    return { bytes: new Uint8Array(res.body), mime };
  } catch {
    return null;
  }
}

/** Downloads one video: no redirects, at most maxBytes. The caller checks its type from its first bytes. */
export async function safeVideo(raw: string, opts: { maxBytes: number; totalMs: number }): Promise<{ bytes: Uint8Array } | null> {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  try {
    const res = await safeGet(url, { maxBytes: opts.maxBytes, deadline: Date.now() + opts.totalMs, accept: 'video/*' });
    if (res.status < 200 || res.status >= 300 || res.body.length < 64) return null;
    return { bytes: new Uint8Array(res.body) };
  } catch {
    return null;
  }
}
