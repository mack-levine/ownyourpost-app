// An in-memory Instagram API (Unified login, on graph.facebook.com) behind a fetch function, for contract
// tests. Shapes follow Meta's docs as read on 2026-12-03 (docs/platforms/instagram.md); nothing here has been
// compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { FACEBOOK_GRAPH } from './graph';
import { insightsAnswer, newInsights } from './fake-insights';

type Step = 'token' | 'me' | 'accounts' | 'create' | 'status' | 'publish' | 'read' | 'insights';
interface Scripted { status: number; body?: unknown; /** apply the write, then fail (or, with throw, lose the answer) */ afterWrite?: boolean; throw?: boolean }
interface Post { id: string; caption?: string; permalink: string; timestamp: string }
export interface FakeInstagramContainer { params: Record<string, string>; checks: number; published: boolean }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
export const igError = (code: number, subcode: number | undefined, message: string) =>
  ({ error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'fake' } });

const IG_MEDIA_METRICS = ['comments', 'facebook_views', 'follows', 'likes', 'profile_activity', 'profile_visits', 'reach', 'reposts', 'saved', 'shares', 'total_interactions', 'views'] as const;

export class FakeInstagram {
  readonly posts: Post[] = [];
  readonly containers = new Map<string, FakeInstagramContainer>();
  readonly calls: { step: Step; params: Record<string, string> }[] = [];
  private readonly script = new Map<Step, Scripted[]>();
  appSecret = 'ig-secret-test';
  token = 'ig-long-1';
  /** Each post's insights, and whether the sign-in may read them. */
  readonly insights = newInsights();
  /** like_count and comments_count on each post; a post missing here answers without them (likes hidden). */
  readonly counts = new Map<string, { like_count?: number; comments_count?: number }>();
  /** What a new container reports before it settles; each status check moves one along. */
  containerStatuses: string[] = ['FINISHED'];
  /** Other accounts the owner included at sign-in, besides this one. */
  readonly otherAccounts: { id: string; username: string }[] = [];
  /** The portfolio the owner picked; null answers /me without it. */
  clientBusinessId: string | null = '900000000000001';
  /** Most accounts per page of /me/assigned_instagram_accounts. */
  accountsPageSize = 100;
  private seq = 0;

  constructor(readonly userId = '17841400000000001', readonly username = 'pinehillpottery', private readonly now: () => number = Date.now) {}

  fail(step: Step, ...outcomes: Scripted[]): void { this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]); }
  steps(): Step[] { return this.calls.map((c) => c.step); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const fields = method === 'POST' ? new URLSearchParams(typeof init?.body === 'string' ? init.body : '') : url.searchParams;
    const params = Object.fromEntries(fields);
    const step = this.stepFor(url, method);
    if (!step) return json(404, igError(100, 33, 'Unsupported request'));
    this.calls.push({ step, params });
    const s = this.script.get(step)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {});
    const res = this.route(step, url.pathname.split('/')[2] ?? '', params);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}) : res;
  };

  private stepFor(url: URL, method: string): Step | null {
    const p = url.pathname;
    if (url.origin !== FACEBOOK_GRAPH) return null;
    if (p === '/v27.0/oauth/access_token') return method === 'GET' ? 'token' : null;
    if (p === '/v27.0/me') return method === 'GET' ? 'me' : null;
    if (p === '/v27.0/me/assigned_instagram_accounts') return method === 'GET' ? 'accounts' : null;
    if (p === `/v27.0/${this.userId}/media`) return method === 'POST' ? 'create' : null;
    if (p === `/v27.0/${this.userId}/media_publish`) return 'publish';
    if (/^\/v27\.0\/c\d+$/.test(p)) return 'status';
    if (/^\/v27\.0\/p\d+$/.test(p)) return 'read';
    if (/^\/v27\.0\/p\d+\/insights$/.test(p)) return method === 'GET' ? 'insights' : null;
    return null;
  }

  private route(step: Step, id: string, q: Record<string, string>): Response {
    if (step === 'token') {
      if (q.client_secret !== this.appSecret || q.code !== 'code-1' || !q.redirect_uri || !q.client_id) {
        return json(400, igError(100, 36009, 'Invalid verification code format.'));
      }
      return json(200, { access_token: this.token, token_type: 'bearer' });
    }
    if (q.access_token !== this.token) return json(400, igError(190, 463, 'Session has expired'));
    if (step === 'me') return json(200, { id: 'sysuser-1', ...(this.clientBusinessId ? { client_business_id: this.clientBusinessId } : {}) });
    if (step === 'accounts') {
      const all = [{ id: this.userId, username: this.username }, ...this.otherAccounts];
      const size = Math.min(Number(q.limit) || 25, this.accountsPageSize);
      const start = q.after ? Number(q.after.replace(/^cur-/, '')) : 0;
      const more = start + size < all.length;
      const cursors = { before: `cur-${start}`, after: `cur-${start + size}` };
      // `next` points somewhere else on purpose: the sign-in must only ever take the cursor from it.
      return json(200, { data: all.slice(start, start + size), paging: { cursors, ...(more ? { next: `https://elsewhere.example.test/next?after=${cursors.after}` } : {}) } });
    }
    if (step === 'create') {
      const item = q.is_carousel_item === 'true';
      if (q.media_type === 'CAROUSEL') {
        const kids = (q.children ?? '').split(',').filter(Boolean);
        if (kids.length < 2 || kids.length > 10 || kids.some((k) => this.containers.get(k)?.params.is_carousel_item !== 'true')) {
          return json(400, igError(100, 2207028, 'Carousel must have 2 to 10 items'));
        }
      } else if (q.media_type === 'REELS') {
        if (!q.video_url?.startsWith('https://') || q.alt_text) return json(400, igError(100, undefined, 'Bad video'));
      } else if (!q.image_url?.startsWith('https://') || (item && q.caption)) {
        return json(400, igError(100, undefined, 'Bad image'));
      }
      const cid = `c${++this.seq}`;
      this.containers.set(cid, { params: q, checks: 0, published: false });
      return json(200, { id: cid });
    }
    if (step === 'status') {
      const c = this.containers.get(id);
      if (!c) return json(400, igError(100, 33, 'Unsupported get request'));
      const status = c.published ? 'PUBLISHED' : this.containerStatuses[Math.min(c.checks++, this.containerStatuses.length - 1)] ?? 'FINISHED';
      return json(200, { id, status_code: status });
    }
    if (step === 'publish') {
      const c = this.containers.get(q.creation_id ?? '');
      if (!c || c.published || c.params.is_carousel_item === 'true') return json(400, igError(24, 2207006, 'The media cannot be found'));
      c.published = true;
      const pid = `p${++this.seq}`;
      this.posts.unshift({ id: pid, ...(c.params.caption ? { caption: c.params.caption } : {}), permalink: `https://www.instagram.com/p/${pid}/`, timestamp: new Date(this.now()).toISOString().replace('.000Z', '+0000') });
      return json(200, { id: pid });
    }
    const p = this.posts.find((x) => x.id === id);
    if (!p) return json(400, igError(100, 33, 'Unsupported get request'));
    // Feed posts and Reels take the same metrics (docs/platforms/instagram.md, post numbers).
    if (step === 'insights') return insightsAnswer(this.insights, id, q.metric, IG_MEDIA_METRICS);
    if (q.fields === 'like_count,comments_count') return json(200, { id, ...this.counts.get(id) });
    return json(200, p);
  }
}
