// An in-memory Threads API behind a fetch function, for contract tests. Shapes follow Meta's docs as read
// on 2026-11-10, photos and carousels on 2026-11-11 (docs/platforms/threads.md); nothing here has been
// compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { THREADS_GRAPH } from './graph';
import { insightsAnswer, newInsights } from './fake-insights';

type Step = 'token' | 'exchange' | 'renew' | 'me' | 'create' | 'status' | 'publish' | 'read' | 'list' | 'delete' | 'insights';
interface Scripted { status: number; body?: unknown; headers?: Record<string, string>; /** apply the write, then fail (or, with throw, lose the answer) */ afterWrite?: boolean; throw?: boolean }
interface Post { id: string; text?: string; media_type: string; children?: string[]; permalink: string; timestamp: string }
export interface FakeContainer {
  mediaType: string;
  text: string;
  imageUrl?: string;
  videoUrl?: string;
  altText?: string;
  isCarouselItem: boolean;
  children?: string[];
  checks: number;
  published: boolean;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A post as the API shows it: the carousel's item list is ours, not a field Threads returns here. */
const shown = ({ children: _children, ...p }: Post) => p;
const graphError = (code: number, message: string, extra: Record<string, unknown> = {}) =>
  json(400, { error: { message, type: 'OAuthException', code, fbtrace_id: 'fake', ...extra } });

export class FakeThreads {
  readonly posts: Post[] = [];
  readonly containers = new Map<string, FakeContainer>();
  readonly calls: { step: Step; method: string }[] = [];
  private readonly script = new Map<Step, Scripted[]>();
  appSecret = 'app-secret-test';
  code = 'code-1';
  token = 'long-1';
  /** What a new container reports before it settles; each status check moves one along. */
  containerStatuses: string[] = ['FINISHED'];
  /** Photo addresses Threads cannot fetch or read: their containers settle as ERROR. */
  readonly brokenImages = new Set<string>();
  expiresIn = 60 * 86_400;
  /** Each post's insights, and whether the sign-in may read them. */
  readonly insights = newInsights();
  /** The most posts one list answer carries, whatever `limit` asks for. */
  pageSize = 100;
  private seq = 0;

  constructor(readonly userId = '17841405793187218', readonly username = 'pinehillpottery', private readonly now: () => number = Date.now) {}

  fail(step: Step, ...outcomes: Scripted[]): void {
    this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]);
  }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin !== THREADS_GRAPH) return json(404, {});
    const method = init?.method ?? 'GET';
    const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const param = (k: string) => (method === 'POST' ? body.get(k) : url.searchParams.get(k));
    const step = this.stepFor(url.pathname, method);
    if (!step) return json(404, { error: { message: 'Unsupported request', type: 'GraphMethodException', code: 100, error_subcode: 33 } });
    this.calls.push({ step, method });

    const scripted = this.script.get(step)?.shift();
    if (scripted?.throw && !scripted.afterWrite) throw new TypeError('fetch failed');
    if (scripted && !scripted.afterWrite) return json(scripted.status, scripted.body ?? {}, scripted.headers);
    const res = this.route(step, url, param);
    if (scripted?.afterWrite) {
      // The write went through and the answer was lost on the way back.
      if (scripted.throw) throw new TypeError('fetch failed');
      return json(scripted.status, scripted.body ?? {}, scripted.headers);
    }
    return res;
  };

  private stepFor(path: string, method: string): Step | null {
    if (path === '/oauth/access_token') return 'token';
    if (path === '/access_token') return 'exchange';
    if (path === '/refresh_access_token') return 'renew';
    if (path === '/v1.0/me') return 'me';
    if (/^\/v1\.0\/\d+\/threads_publish$/.test(path)) return 'publish';
    if (/^\/v1\.0\/\d+\/threads$/.test(path)) return method === 'POST' ? 'create' : 'list';
    if (/^\/v1\.0\/c\d+$/.test(path)) return 'status';
    if (/^\/v1\.0\/p\d+$/.test(path)) return method === 'DELETE' ? 'delete' : 'read';
    if (/^\/v1\.0\/p\d+\/insights$/.test(path)) return method === 'GET' ? 'insights' : null;
    return null;
  }

  private route(step: Step, url: URL, param: (k: string) => string | null): Response {
    if (step === 'token') {
      if (param('client_secret') !== this.appSecret || param('code') !== this.code || param('grant_type') !== 'authorization_code') {
        return json(400, { error_type: 'OAuthException', code: 400, error_message: 'Invalid authorization code' });
      }
      // user_id comes back as a bare number, as in Meta's sample.
      return new Response(`{"access_token":"short-1","token_type":"bearer","user_id":${this.userId}}`, { status: 200 });
    }
    if (step === 'exchange') {
      if (param('client_secret') !== this.appSecret || param('access_token') !== 'short-1') return graphError(190, 'Invalid OAuth access token');
      return json(200, { access_token: this.token, token_type: 'bearer', expires_in: this.expiresIn });
    }
    if (param('access_token') !== this.token) return graphError(190, 'Error validating access token: Session has expired', { error_subcode: 463 });
    if (step === 'renew') {
      this.token = `long-${++this.seq + 1}`;
      return json(200, { access_token: this.token, token_type: 'bearer', expires_in: this.expiresIn });
    }
    if (step === 'me') return json(200, { id: this.userId, username: this.username });
    if (step === 'create') {
      const mediaType = param('media_type') ?? '';
      const text = param('text') ?? '';
      const imageUrl = param('image_url') ?? undefined;
      const altText = param('alt_text') ?? undefined;
      const isCarouselItem = param('is_carousel_item') === 'true';
      if (Buffer.byteLength(text, 'utf8') > 500) return graphError(100, 'Param text must be at most 500 characters long.');
      if (altText !== undefined && (mediaType === 'TEXT' || mediaType === 'CAROUSEL')) return graphError(100, 'alt_text is for images and videos only');
      if (altText !== undefined && altText.length > 1000) return graphError(100, 'Param alt_text must be at most 1000 characters long.');
      let children: string[] | undefined;
      if (mediaType === 'TEXT') {
        if (!text) return graphError(100, 'Invalid parameter');
      } else if (mediaType === 'IMAGE') {
        if (!imageUrl || !imageUrl.startsWith('https://')) return graphError(100, 'Param image_url is required');
      } else if (mediaType === 'VIDEO') {
        const videoUrl = param('video_url') ?? '';
        if (!videoUrl.startsWith('https://')) return graphError(100, 'Param video_url is required');
      } else if (mediaType === 'CAROUSEL') {
        children = (param('children') ?? '').split(',').filter(Boolean);
        if (children.length < 2 || children.length > 20) return graphError(100, 'A carousel needs 2 to 20 children');
        for (const id of children) {
          const c = this.containers.get(id);
          if (!c || !c.isCarouselItem || c.published) return graphError(100, `The media with id ${id} cannot be used in a carousel`);
        }
      } else {
        return graphError(100, 'Invalid parameter');
      }
      const id = `c${++this.seq}`;
      this.containers.set(id, {
        mediaType, text, isCarouselItem, checks: 0, published: false,
        ...(param('video_url') ? { videoUrl: param('video_url')! } : {}),
        ...(imageUrl !== undefined ? { imageUrl } : {}), ...(altText !== undefined ? { altText } : {}), ...(children ? { children } : {}),
      });
      return json(200, { id });
    }
    if (step === 'status') {
      const id = url.pathname.split('/').pop()!;
      const c = this.containers.get(id);
      if (!c) return graphError(100, 'Unsupported get request', { error_subcode: 33 });
      const broken = c.imageUrl !== undefined && this.brokenImages.has(c.imageUrl);
      const status = broken ? 'ERROR' : c.published ? 'PUBLISHED' : this.containerStatuses[Math.min(c.checks++, this.containerStatuses.length - 1)] ?? 'FINISHED';
      return json(200, { id, status, ...(status === 'ERROR' ? { error_message: 'UNKNOWN' } : {}) });
    }
    if (step === 'publish') {
      const c = this.containers.get(param('creation_id') ?? '');
      // A carousel item is published only as part of its carousel.
      if (!c || c.published || c.isCarouselItem) return graphError(100, 'The media with this id cannot be found');
      c.published = true;
      for (const child of c.children ?? []) this.containers.get(child)!.published = true;
      const id = `p${++this.seq}`;
      this.posts.unshift({ id, ...(c.text ? { text: c.text } : {}), media_type: c.mediaType === 'IMAGE' || c.mediaType === 'VIDEO' ? c.mediaType : c.mediaType === 'CAROUSEL' ? 'CAROUSEL_ALBUM' : 'TEXT_POST', ...(c.children ? { children: c.children } : {}), permalink: `https://www.threads.com/@${this.username}/post/${id}`, timestamp: new Date(this.now()).toISOString().replace('.000Z', '+0000') });
      return json(200, { id });
    }
    if (step === 'insights') {
      const id = url.pathname.split('/')[2]!;
      if (!this.posts.some((p) => p.id === id)) return graphError(100, 'Unsupported get request', { error_subcode: 33 });
      return insightsAnswer(this.insights, id, param('metric'), ['views', 'likes', 'replies', 'reposts', 'quotes', 'shares']);
    }
    if (step === 'read' || step === 'delete') {
      const id = url.pathname.split('/').pop()!;
      const at = this.posts.findIndex((p) => p.id === id);
      if (at < 0) return graphError(100, 'Unsupported get request', { error_subcode: 33 });
      if (step === 'delete') {
        this.posts.splice(at, 1);
        return json(200, { success: true });
      }
      return json(200, shown(this.posts[at]!));
    }
    // list: newest first, `limit` at a time, with an `after` cursor and a `next` address while more remain
    const since = Number(url.searchParams.get('since') ?? 0) * 1000;
    const until = Number(url.searchParams.get('until') ?? 4e9) * 1000;
    const all = this.posts.filter((p) => { const t = Date.parse(p.timestamp); return t >= since && t <= until; });
    const start = Number(url.searchParams.get('after') ?? 0);
    const end = start + Math.min(this.pageSize, Number(url.searchParams.get('limit') ?? 25));
    const more = end < all.length;
    return json(200, { data: all.slice(start, end).map(shown), paging: { cursors: { after: String(end) }, ...(more ? { next: 'https://graph.threads.com/next' } : {}) } });
  }
}
