// An in-memory Mastodon server behind a fetch function, for contract tests. Shapes follow the docs as read on
// 2026-12-02 (docs/platforms/mastodon.md); nothing here has been compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';

type Step = 'apps' | 'token' | 'me' | 'media' | 'media_get' | 'status' | 'status_get' | 'status_delete' | 'read_media';
interface Scripted { status: number; body?: unknown; /** apply the write, then fail (or, with throw, lose the answer) */ afterWrite?: boolean; throw?: boolean }
export interface FakeMedia { id: string; description?: string; type: string; size: number; readyAfter: number }
export interface FakeStatus { id: string; text: string; mediaIds: string[]; visibility: string }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeMastodon {
  readonly origin: string;
  readonly statuses: FakeStatus[] = [];
  readonly media = new Map<string, FakeMedia>();
  readonly calls: { step: Step; headers: Record<string, string>; fields: Record<string, string | string[]> }[] = [];
  readonly apps: { client_id: string; client_secret: string; redirect_uris: string; scopes: string }[] = [];
  readonly files = new Map<string, { bytes: number; type: string }>();
  token = 'mastodon-token-1';
  /** Polls a video needs before it is ready. */
  videoPolls = 1;
  private readonly idempotent = new Map<string, string>();
  private readonly script = new Map<Step, Scripted[]>();
  private seq = 100;

  constructor(readonly host = 'mastodon.example', readonly username = 'pinehillpottery') {
    this.origin = `https://${host}`;
  }

  fail(step: Step, ...outcomes: Scripted[]): void { this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]); }
  steps(): Step[] { return this.calls.map((c) => c.step); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    if (url.origin === 'https://storage.example.test') return this.readStorage(url);
    if (url.origin !== this.origin) return json(404, { error: 'Record not found' });
    const headers = Object.fromEntries(new Headers(init?.headers));
    const fields: Record<string, string | string[]> = {};
    const file: { size: number; type: string } = { size: 0, type: '' };
    const body = init?.body;
    if (body instanceof URLSearchParams || body instanceof FormData) {
      for (const [k, v] of body.entries()) {
        if (typeof v !== 'string') { file.size = v.size; file.type = v.type; continue; }
        const prev = fields[k];
        fields[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
      }
    }
    const step = stepFor(url.pathname, method);
    if (!step) return json(404, { error: 'Record not found' });
    this.calls.push({ step, headers, fields });
    const s = this.script.get(step)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {});
    const res = this.route(step, url.pathname.split('/').pop()!, headers, fields, file);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}) : res;
  };

  /** Stands in for Own Your Post's storage: a signed address returns some bytes of the file's type. */
  private readStorage(url: URL): Response {
    this.calls.push({ step: 'read_media', headers: {}, fields: {} });
    const s = this.script.get('read_media')?.shift();
    if (s) return json(s.status, s.body ?? {});
    const type = url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg';
    return new Response(new Uint8Array(1234), { status: 200, headers: { 'content-type': type, 'content-length': '1234' } });
  }

  private route(step: Step, last: string, h: Record<string, string>, f: Record<string, string | string[]>, file: { size: number; type: string }): Response {
    if (step === 'apps') {
      if (!f.client_name || !f.redirect_uris) return json(422, { error: 'Validation failed: Redirect URI must be an absolute URI.' });
      const app = { client_id: `client-${this.apps.length + 1}`, client_secret: `secret-${this.apps.length + 1}`, redirect_uris: String(f.redirect_uris), scopes: String(f.scopes) };
      this.apps.push(app);
      return json(200, { id: '1', name: f.client_name, client_id: app.client_id, client_secret: app.client_secret, client_secret_expires_at: 0, redirect_uris: [app.redirect_uris], scopes: String(f.scopes).split(' ') });
    }
    if (step === 'token') {
      const app = this.apps.find((a) => a.client_id === f.client_id && a.client_secret === f.client_secret);
      if (!app) return json(401, { error: 'invalid_client', error_description: 'Client authentication failed' });
      if (f.code !== 'code-1' || f.redirect_uri !== app.redirect_uris) return json(400, { error: 'invalid_grant', error_description: 'The provided authorization grant is invalid' });
      return json(200, { access_token: this.token, token_type: 'Bearer', scope: String(f.scope), created_at: 1_700_000_000 });
    }
    if (h.authorization !== `Bearer ${this.token}`) return json(401, { error: 'The access token is invalid' });
    if (step === 'me') return json(200, { id: '109000000000000001', username: this.username, acct: this.username, statuses_count: this.statuses.length });
    if (step === 'media') {
      if (!file.size) return json(422, { error: 'Validation failed: File content type is invalid, File is invalid' });
      const id = String(++this.seq);
      const video = file.type.startsWith('video/');
      this.media.set(id, { id, type: file.type, size: file.size, readyAfter: video ? this.videoPolls : 0, ...(typeof f.description === 'string' ? { description: f.description } : {}) });
      return video
        ? json(202, { id, type: 'video', url: null, preview_url: `${this.origin}/p/${id}.png` })
        : json(200, { id, type: 'image', url: `${this.origin}/m/${id}.jpg`, description: f.description ?? null });
    }
    if (step === 'media_get') {
      const m = this.media.get(last);
      if (!m) return json(404, { error: 'Record not found' });
      if (m.readyAfter > 0) { m.readyAfter--; return json(206, { id: m.id, type: 'video', url: null }); }
      return json(200, { id: m.id, type: 'video', url: `${this.origin}/m/${m.id}.mp4` });
    }
    if (step === 'status') {
      const key = h['idempotency-key'];
      const known = key ? this.idempotent.get(key) : undefined;
      if (known) return json(200, this.out(this.statuses.find((x) => x.id === known)!));
      const mediaIds = ([] as string[]).concat(f['media_ids[]'] ?? []);
      const text = typeof f.status === 'string' ? f.status : '';
      if (!text && !mediaIds.length) return json(422, { error: "Validation failed: Text can't be blank" });
      if ([...text].length > 500) return json(422, { error: 'Validation failed: Text character limit of 500 exceeded' });
      if (mediaIds.some((id) => !this.media.has(id))) return json(422, { error: 'Validation failed: Media is invalid' });
      if (mediaIds.some((id) => this.media.get(id)!.readyAfter > 0)) return json(422, { error: 'Cannot attach files that have not finished processing. Try again in a moment!' });
      const st: FakeStatus = { id: String(++this.seq), text, mediaIds, visibility: String(f.visibility ?? 'public') };
      this.statuses.unshift(st);
      if (key) this.idempotent.set(key, st.id);
      return json(200, this.out(st));
    }
    const st = this.statuses.find((x) => x.id === last);
    if (step === 'status_delete') {
      if (!st) return json(404, { error: 'Record not found' });
      this.statuses.splice(this.statuses.indexOf(st), 1);
      return json(200, this.out(st));
    }
    return st ? json(200, this.out(st)) : json(404, { error: 'Record not found' });
  }

  private out(st: FakeStatus) {
    return {
      id: st.id, created_at: '2026-12-02T15:00:00.000Z', visibility: st.visibility,
      uri: `${this.origin}/users/${this.username}/statuses/${st.id}`, url: `${this.origin}/@${this.username}/${st.id}`,
      content: `<p>${st.text}</p>`, replies_count: 0, reblogs_count: 0, favourites_count: 0,
      media_attachments: st.mediaIds.map((id) => ({ id })),
    };
  }
}

function stepFor(path: string, method: string): Step | null {
  if (method === 'POST' && path === '/api/v1/apps') return 'apps';
  if (method === 'POST' && path === '/oauth/token') return 'token';
  if (method === 'GET' && path === '/api/v1/accounts/verify_credentials') return 'me';
  if (method === 'POST' && path === '/api/v2/media') return 'media';
  if (method === 'GET' && /^\/api\/v1\/media\/\d+$/.test(path)) return 'media_get';
  if (method === 'POST' && path === '/api/v1/statuses') return 'status';
  if (method === 'GET' && /^\/api\/v1\/statuses\/\d+$/.test(path)) return 'status_get';
  if (method === 'DELETE' && /^\/api\/v1\/statuses\/\d+$/.test(path)) return 'status_delete';
  return null;
}
