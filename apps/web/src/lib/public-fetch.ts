import 'server-only';
import { lookup, type LookupAddress } from 'node:dns';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { NotSent, type Fetch } from '@sentstamp/connectors';
import { publicAddress } from './public-address';

// A fetch for a server the owner named, such as their Mastodon server, and for the platforms whose secret is
// in the request address (Telegram's bot token, Discord's webhook token), so the address never reaches the
// framework's fetch tracing. It only speaks https, never follows a redirect, and connects only to public
// addresses: the name is looked up as the connection is made and refused if any address is private, loopback,
// link-local or otherwise not on the public internet, so a second lookup cannot swap one in. Answers over 5 MB
// are cut off. A failure before the secure connection is made throws NotSent: nothing reached the server.

const MAX_ANSWER = 5_000_000;

class NotPublic extends NotSent {
  readonly code = 'ENOTPUBLIC';
  constructor() { super('That server is not on the public internet.'); }
}

const publicLookup = ((hostname: string, options: { all?: boolean; family?: number }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
  lookup(hostname, { all: true, verbatim: true, ...(options.family ? { family: options.family } : {}) }, (err, found) => {
    if (err) return cb(err, '');
    if (!found.length || found.some((a) => !publicAddress(a.address))) return cb(new NotPublic(), '');
    if (options.all) cb(null, found);
    else cb(null, found[0]!.address, found[0]!.family);
  });
}) as unknown as LookupFunction;

export const publicFetch: Fetch = async (input, init) => {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password) throw new NotPublic();
  const req = new Request(url, init);
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(literal) && !publicAddress(literal)) throw new NotPublic();
  const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
  const headers: Record<string, string> = Object.fromEntries(req.headers);
  if (body) headers['content-length'] = String(body.length);

  return new Promise<Response>((resolve, reject) => {
    // agent: false gives every request its own new connection, so "has it connected yet" is always known.
    const r = https.request(url, { method: req.method, headers, lookup: publicLookup, agent: false, ...(init?.signal ? { signal: init.signal } : {}) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_ANSWER) { r.destroy(new Error('The server answered with too much.')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        const status = res.statusCode ?? 502;
        const out = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : v);
        resolve(new Response([101, 204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status: status < 200 ? 502 : status, headers: out }));
      });
      res.on('error', reject);
    });
    // Until the secure connection is up, no byte of the request has left this machine.
    let reached = false;
    r.on('socket', (sock) => {
      // A socket that is already connected may already carry the request: count it as reached.
      if (r.reusedSocket || !sock.connecting) reached = true;
      else sock.once('connect', () => { reached = true; });
    });
    r.on('error', (e) => reject(reached || e instanceof NotSent ? e : new NotSent(e.message)));
    r.end(body);
  });
};
