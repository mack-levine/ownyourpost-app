// An in-memory Slack Web API behind a fetch function, for contract tests. Shapes follow Slack's docs as read
// on 2026-12-02 (docs/platforms/slack.md); nothing here has been compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { SLACK_API } from './api';

type Step = 'auth.test' | 'chat.postMessage' | 'chat.getPermalink' | 'files.getUploadURLExternal' | 'upload' | 'files.completeUploadExternal' | 'chat.delete';
interface Scripted { status: number; body?: unknown; afterWrite?: boolean; throw?: boolean; headers?: Record<string, string> }
export interface FakeSlackMessage { ts: string; channel: string; text?: string; files: string[] }

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export class FakeSlack {
  readonly token = 'xoxb-1111111111-2222222222222-AbCdEfGhIjKlMnOpQrStUvWx';
  readonly channelId = 'C0123456789';
  inChannel = true;
  readonly messages: FakeSlackMessage[] = [];
  readonly uploads = new Map<string, { filename: string; length: number; alt?: string; received?: number }>();
  readonly calls: { step: Step; fields: Record<string, string> }[] = [];
  private readonly script = new Map<Step, Scripted[]>();
  private seq = 0;

  fail(step: Step, ...outcomes: Scripted[]): void { this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]); }
  steps(): Step[] { return this.calls.map((c) => c.step); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin === 'https://storage.example.test') {
      const type = url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/png';
      return new Response(new Uint8Array(3000), { status: 200, headers: { 'content-type': type } });
    }
    let step: Step;
    let fields: Record<string, string>;
    if (url.origin === 'https://files.slack.com' && url.pathname.startsWith('/upload/v1/')) {
      step = 'upload';
      fields = { id: url.pathname.split('/').pop()! };
    } else if (url.origin + url.pathname.replace(/\/[^/]+$/, '') === SLACK_API) {
      step = url.pathname.split('/').pop() as Step;
      fields = Object.fromEntries(init?.body instanceof URLSearchParams ? init.body : new URLSearchParams());
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== `Bearer ${this.token}`) return json(200, { ok: false, error: 'invalid_auth' });
    } else return json(404, {});
    this.calls.push({ step, fields });
    const s = this.script.get(step)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {}, s.headers);
    const res = await this.route(step, fields, init?.body);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}, s.headers) : res;
  };

  private async route(step: Step, f: Record<string, string>, body: unknown): Promise<Response> {
    const ok = (o: Record<string, unknown>) => json(200, { ok: true, ...o });
    const no = (error: string) => json(200, { ok: false, error });
    if (step === 'auth.test') return ok({ url: 'https://pinehill.slack.com/', team: "Pine Hill's", user: 'sentstamp', team_id: 'T0123', user_id: 'U0BOT', bot_id: 'B0BOT' });
    if (step === 'upload') {
      const u = this.uploads.get(f.id!);
      if (!u || !(body instanceof Blob)) return new Response('bad', { status: 400 });
      u.received = body.size;
      return new Response('OK - 3000', { status: 200 });
    }
    if (step === 'files.getUploadURLExternal') {
      if (!f.filename || !f.length) return no('invalid_arguments');
      const id = `F0${++this.seq}`;
      this.uploads.set(id, { filename: f.filename, length: Number(f.length), ...(f.alt_txt ? { alt: f.alt_txt } : {}) });
      return ok({ upload_url: `https://files.slack.com/upload/v1/${id}`, file_id: id });
    }
    if (step === 'chat.getPermalink') {
      const m = this.messages.find((x) => x.ts === f.message_ts && x.channel === f.channel);
      return m ? ok({ channel: m.channel, permalink: `https://pinehill.slack.com/archives/${m.channel}/p${m.ts.replace('.', '')}` }) : no('message_not_found');
    }
    if (step === 'chat.delete') {
      const i = this.messages.findIndex((x) => x.ts === f.ts && x.channel === f.channel);
      if (i < 0) return no('message_not_found');
      this.messages.splice(i, 1);
      return ok({ channel: f.channel, ts: f.ts });
    }
    if (f.channel !== this.channelId && f.channel_id !== this.channelId) return no('channel_not_found');
    if (!this.inChannel) return no('not_in_channel');
    const ts = `1764687600.${String(++this.seq).padStart(6, '0')}`;
    if (step === 'chat.postMessage') {
      if (!f.text) return no('no_text');
      this.messages.push({ ts, channel: this.channelId, text: f.text, files: [] });
      return ok({ channel: this.channelId, ts, message: { text: f.text, ts } });
    }
    const files = JSON.parse(f.files ?? '[]') as { id: string; title: string }[];
    if (!files.length || files.some((x) => this.uploads.get(x.id)?.received !== this.uploads.get(x.id)?.length)) return no('invalid_arguments');
    this.messages.push({ ts, channel: this.channelId, files: files.map((x) => x.id), ...(f.initial_comment ? { text: f.initial_comment } : {}) });
    return ok({ files: files.map((x) => ({ id: x.id, title: x.title })) });
  }
}
