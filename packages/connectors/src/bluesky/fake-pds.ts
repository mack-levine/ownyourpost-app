// An in-memory Bluesky PDS and public AppView behind a fetch function, for contract tests.
// Response shapes follow the lexicons (fixtures/lexicon-shapes.json); fixtures/recorded/ holds real,
// sanitized responses once the verify script has run, and a test checks the two agree.
import shapes from './fixtures/lexicon-shapes.json' with { type: 'json' };
import type { Fetch } from './xrpc';

export const FAKE_PDS = 'https://pds.fake.invalid';
export const FAKE_MEDIA = 'https://media.fake.invalid';

interface Stored { uri: string; cid: string; value: Record<string, unknown> }
interface Scripted { status: number; body?: unknown; headers?: Record<string, string>; /** apply the write, then fail */ afterWrite?: boolean; throw?: boolean }

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export class FakePds {
  readonly records = new Map<string, Stored>();   // rkey -> record
  readonly blobs: { mime: string; size: number }[] = [];
  /** Record keys passed to deleteRecord, in call order. */
  readonly deleted: string[] = [];
  readonly calls: { nsid: string; auth: string | null }[] = [];
  readonly handles = new Map<string, string>([['friend.bsky.social', 'did:plc:friend']]);
  private readonly script = new Map<string, Scripted[]>();
  accessJwt = 'access-1';
  refreshJwt = 'refresh-1';
  /** The next authenticated call answers ExpiredToken once. */
  expireAccessToken = false;
  refreshFails = false;
  /** What createRecord answers when the rkey exists. Not documented by Bluesky; the verify script checks it. */
  duplicateRkey: Scripted = { status: 400, body: { error: 'InvalidRequest', message: 'Record already exists' } };
  private seq = 0;

  constructor(readonly did = 'did:plc:pinehillpottery', readonly handle = 'pinehillpottery.bsky.social') {}

  /** Queue an outcome for the next call to `nsid`. */
  fail(nsid: string, ...outcomes: Scripted[]): void {
    this.script.set(nsid, [...(this.script.get(nsid) ?? []), ...outcomes]);
  }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin === FAKE_MEDIA) return new Response(new Uint8Array(Number(url.searchParams.get('size') ?? 1000)), { status: 200 });
    const nsid = url.pathname.replace('/xrpc/', '');
    const auth = new Headers(init?.headers).get('authorization');
    this.calls.push({ nsid, auth });

    const scripted = this.script.get(nsid)?.shift();
    if (scripted?.throw) throw new TypeError('fetch failed');
    if (scripted && !scripted.afterWrite) return json(scripted.status, scripted.body ?? {}, scripted.headers);

    const res = await this.route(nsid, url, init, auth);
    if (scripted?.afterWrite) return json(scripted.status, scripted.body ?? {}, scripted.headers);
    return res;
  };

  private async route(nsid: string, url: URL, init: RequestInit | undefined, auth: string | null): Promise<Response> {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    const q = url.searchParams;

    // Public AppView, no auth.
    if (nsid === 'com.atproto.identity.resolveHandle') {
      const did = this.handles.get(q.get('handle') ?? '');
      return did ? json(200, { did }) : json(400, { error: 'HandleNotFound', message: 'Unable to resolve handle' });
    }
    if (nsid === 'app.bsky.feed.getPosts') {
      return json(200, { posts: q.getAll('uris').filter((u) => [...this.records.values()].some((r) => r.uri === u)).map((uri) => ({ ...shapes.postView, uri })) });
    }
    if (nsid === 'app.bsky.actor.getProfile') return json(200, { ...shapes.profileView, did: this.did, handle: this.handle });

    if (nsid === 'com.atproto.server.createSession') {
      if (body?.password !== 'app-pass-test') return json(401, { error: 'AuthenticationRequired', message: 'Invalid identifier or password' });
      return json(200, this.session());
    }
    if (nsid === 'com.atproto.server.refreshSession') {
      if (this.refreshFails || auth !== `Bearer ${this.refreshJwt}`) return json(400, { error: 'ExpiredToken', message: 'Token has expired' });
      this.seq++;
      this.accessJwt = `access-r${this.seq}`;
      this.refreshJwt = `refresh-r${this.seq}`;
      return json(200, this.session());
    }

    // Everything below needs the access token.
    if (this.expireAccessToken) {
      this.expireAccessToken = false;
      this.accessJwt = 'access-stale';
      return json(400, { error: 'ExpiredToken', message: 'Token has expired' });
    }
    if (auth !== `Bearer ${this.accessJwt}`) return json(401, { error: 'AuthenticationRequired', message: 'Invalid token' });

    switch (nsid) {
      case 'com.atproto.repo.uploadBlob': {
        const size = (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
        const mime = new Headers(init?.headers).get('content-type') ?? 'application/octet-stream';
        this.blobs.push({ mime, size });
        return json(200, { blob: { ...shapes.blob, ref: { $link: `bafkreiblob${this.blobs.length}` }, mimeType: mime, size } });
      }
      case 'com.atproto.repo.createRecord': {
        const rkey = String(body?.rkey ?? `auto${++this.seq}`);
        if (this.records.has(rkey)) return json(this.duplicateRkey.status, this.duplicateRkey.body ?? {});
        const uri = `at://${this.did}/app.bsky.feed.post/${rkey}`;
        const cid = `bafyreipost${this.records.size + 1}`;
        this.records.set(rkey, { uri, cid, value: body?.record as Record<string, unknown> });
        return json(200, { ...shapes.createRecord, uri, cid });
      }
      case 'com.atproto.repo.getRecord': {
        const r = this.records.get(q.get('rkey') ?? '');
        return r ? json(200, r) : json(400, { error: 'RecordNotFound', message: 'Could not locate record' });
      }
      case 'com.atproto.repo.listRecords': {
        const all = [...this.records.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([, r]) => r);
        const start = Number(q.get('cursor') ?? 0);
        const limit = Number(q.get('limit') ?? 50);
        const page = all.slice(start, start + limit);
        return json(200, { records: page, ...(start + limit < all.length ? { cursor: String(start + limit) } : {}) });
      }
      case 'com.atproto.repo.deleteRecord':
        this.deleted.push(String(body?.rkey));
        this.records.delete(String(body?.rkey));
        return json(200, {});
      default:
        return json(400, { error: 'MethodNotImplemented', message: nsid });
    }
  }

  private session() {
    return {
      ...shapes.createSession, did: this.did, handle: this.handle, accessJwt: this.accessJwt, refreshJwt: this.refreshJwt,
      didDoc: { ...shapes.createSession.didDoc, id: this.did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: FAKE_PDS }] },
    };
  }
}

/** A rendition URL the fake serves, `size` bytes long. */
export const fakeMediaUrl = (name: string, size = 1000) => `${FAKE_MEDIA}/${name}?size=${size}`;
