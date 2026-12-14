// An in-memory Facebook Pages API behind a fetch function, for contract tests. Shapes follow Meta's docs as
// read on 2026-12-02 (docs/platforms/facebook-pages.md); nothing here has been compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { FACEBOOK_GRAPH } from './graph';
import { insightsAnswer, newInsights } from './fake-insights';

type Step = 'token' | 'exchange' | 'me' | 'accounts' | 'photo' | 'feed' | 'reel_start' | 'reel_finish' | 'upload' | 'read' | 'delete' | 'insights';
interface Scripted { status: number; body?: unknown; /** apply the write, then fail (or, with throw, lose the answer) */ afterWrite?: boolean; throw?: boolean }
interface Post { id: string; message?: string; photos: string[]; created_time: string }
interface Reel { id: string; description?: string; fileUrl?: string; finished: boolean; status: Record<string, unknown> }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fbError = (code: number, message: string, subcode?: number) => ({ error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}) } });

const FB_POST_METRICS = ['post_media_view', 'post_total_media_view_unique', 'post_reactions_by_type_total', 'post_clicks', 'post_clicks_by_type'] as const;

export class FakeFacebook {
  readonly posts: Post[] = [];
  readonly reels = new Map<string, Reel>();
  readonly photos = new Map<string, Record<string, string>>();
  readonly calls: { step: Step; params: Record<string, string>; headers: Record<string, string> }[] = [];
  private readonly script = new Map<Step, Scripted[]>();
  /** Each post's views and reach, and whether the sign-in may read insights. */
  readonly insights = newInsights();
  /** Reactions, comments and shares on each post or Reel; a key left out is not in the answer. */
  readonly counts = new Map<string, { reactions?: number; comments?: number; shares?: number }>();
  appSecret = 'fb-secret-test';
  pageToken = 'page-token-1';
  pages: Record<string, unknown>[];
  private seq = 100;

  constructor(readonly pageId = '61500000000001', private readonly now: () => number = Date.now) {
    this.pages = [{ id: pageId, name: "Pine Hill Pottery", username: 'pinehillpottery', access_token: this.pageToken, tasks: ['CREATE_CONTENT', 'MODERATE'] }];
  }

  fail(step: Step, ...outcomes: Scripted[]): void { this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]); }
  steps(): Step[] { return this.calls.map((c) => c.step); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const fields = method === 'POST' ? new URLSearchParams(typeof init?.body === 'string' ? init.body : '') : url.searchParams;
    const params = Object.fromEntries(fields);
    const headers = Object.fromEntries(new Headers(init?.headers));
    const step = this.stepFor(url, method, params);
    if (!step) return json(404, fbError(100, 'Unsupported request', 33));
    this.calls.push({ step, params, headers });
    const s = this.script.get(step)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {});
    const res = this.route(step, step === 'insights' ? url.pathname.split('/')[2]! : url.pathname.split('/').pop()!, params, headers);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}) : res;
  };

  private stepFor(url: URL, method: string, q: Record<string, string>): Step | null {
    const p = url.pathname;
    if (url.origin === 'https://rupload.facebook.com') return /^\/video-upload\/v27\.0\/\d+$/.test(p) ? 'upload' : null;
    if (url.origin !== FACEBOOK_GRAPH) return null;
    if (p === '/v27.0/oauth/access_token') return q.grant_type === 'fb_exchange_token' ? 'exchange' : 'token';
    if (p === '/v27.0/me') return 'me';
    if (p === '/v27.0/me/accounts') return 'accounts';
    if (p === `/v27.0/${this.pageId}/photos`) return 'photo';
    if (p === `/v27.0/${this.pageId}/feed`) return method === 'POST' ? 'feed' : null;
    if (p === `/v27.0/${this.pageId}/video_reels`) return method === 'GET' ? null : q.upload_phase === 'start' ? 'reel_start' : 'reel_finish';
    if (/^\/v27\.0\/(\d+_\d+|\d+)$/.test(p)) return method === 'DELETE' ? 'delete' : 'read';
    if (/^\/v27\.0\/\d+_\d+\/insights$/.test(p)) return method === 'GET' ? 'insights' : null;
    return null;
  }

  private route(step: Step, id: string, q: Record<string, string>, h: Record<string, string>): Response {
    if (step === 'token') {
      return q.client_secret === this.appSecret && q.code === 'code-1' ? json(200, { access_token: 'user-short', token_type: 'bearer', expires_in: 5000 }) : json(400, fbError(100, 'Invalid verification code'));
    }
    if (step === 'exchange') {
      return q.client_secret === this.appSecret && q.fb_exchange_token === 'user-short' ? json(200, { access_token: 'user-long', expires_in: 5_183_944 }) : json(400, fbError(190, 'Invalid token'));
    }
    if (step === 'me' || step === 'accounts') {
      if (q.access_token !== 'user-long') return json(400, fbError(190, 'Invalid token'));
      return step === 'me' ? json(200, { id: '9001' }) : json(200, { data: this.pages });
    }
    if (step === 'upload') {
      const r = this.reels.get(id);
      if (!r || h.authorization !== `OAuth ${this.pageToken}` || !h.file_url?.startsWith('https://')) return json(400, { debug_info: { message: 'the file could not be read' } });
      r.fileUrl = h.file_url;
      return json(200, { success: true });
    }
    if (q.access_token !== this.pageToken) return json(400, fbError(190, 'Session has expired', 463));
    const post = (message: string | undefined, photos: string[]) => {
      const pid = `${this.pageId}_${++this.seq}`;
      this.posts.unshift({ id: pid, ...(message ? { message } : {}), photos, created_time: new Date(this.now()).toISOString() });
      return pid;
    };
    if (step === 'photo') {
      if (!q.url?.startsWith('https://')) return json(400, fbError(100, 'url is required'));
      const photoId = String(++this.seq);
      this.photos.set(photoId, q);
      return q.published === 'false' ? json(200, { id: photoId }) : json(200, { id: photoId, post_id: post(q.caption, [photoId]) });
    }
    if (step === 'feed') {
      const photos: string[] = [];
      for (let i = 0; q[`attached_media[${i}]`]; i++) photos.push((JSON.parse(q[`attached_media[${i}]`]!) as { media_fbid: string }).media_fbid);
      if (photos.some((p) => !this.photos.has(p)) || (!photos.length && !q.message)) return json(400, fbError(100, 'Invalid parameter'));
      return json(200, { id: post(q.message, photos) });
    }
    if (step === 'reel_start') {
      const vid = String(++this.seq);
      this.reels.set(vid, { id: vid, finished: false, status: { video_status: 'uploading' } });
      return json(200, { video_id: vid, upload_url: `https://rupload.facebook.com/video-upload/${vid}` });
    }
    if (step === 'reel_finish') {
      const r = this.reels.get(q.video_id ?? '');
      if (!r?.fileUrl || q.video_state !== 'PUBLISHED') return json(400, fbError(100, 'Missing parameter'));
      r.finished = true;
      r.description = q.description;
      r.status = { video_status: 'processing', uploading_phase: { status: 'complete' }, processing_phase: { status: 'in_progress' }, publishing_phase: { status: 'not_started' } };
      return json(200, { success: true });
    }
    const reel = this.reels.get(id);
    const known = !!reel || this.posts.some((p) => p.id === id);
    if (!known) return json(400, fbError(100, 'Unsupported get request', 33));
    if (step === 'delete') {
      this.posts.splice(this.posts.findIndex((p) => p.id === id), 1);
      return json(200, { success: true });
    }
    if (step === 'insights') return insightsAnswer(this.insights, id, q.metric, FB_POST_METRICS);
    if (q.fields?.includes('reactions.')) {
      // Field expansion with summaries, as on the reactions and comments edges (docs/platforms/facebook-pages.md).
      if (reel && q.fields.split(',').includes('shares')) return json(400, fbError(100, 'Tried accessing nonexisting field (shares)'));
      const c = this.counts.get(id) ?? {};
      return json(200, {
        id,
        ...(c.shares !== undefined ? { shares: { count: c.shares } } : {}),
        ...(c.reactions !== undefined ? { reactions: { data: [], summary: { total_count: c.reactions, viewer_reaction: 'NONE' } } } : {}),
        ...(c.comments !== undefined ? { comments: { data: [], summary: { order: 'chronological', total_count: c.comments } } } : {}),
      });
    }
    if (reel) return json(200, q.fields === 'status' ? { id, status: reel.status } : { id, permalink_url: `/reel/${id}/` });
    return json(200, { id, permalink_url: `https://www.facebook.com/${id}` });
  }
}
