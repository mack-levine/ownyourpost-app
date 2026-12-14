// An in-memory Discord webhook behind a fetch function, for contract tests. Shapes follow Discord's docs as
// read on 2026-12-02 (docs/platforms/discord.md); nothing here has been compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { DISCORD_API } from './api';

type Step = 'get_webhook' | 'execute' | 'get_message' | 'delete_message';
interface Scripted { status: number; body?: unknown; afterWrite?: boolean; throw?: boolean }
export interface FakeDiscordMessage { id: string; content?: string; files: { name: string; type: string; size: number }[]; attachments: Record<string, unknown>[]; allowedMentions: unknown }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeDiscord {
  readonly webhookId = '1300000000000000001';
  readonly token = 'Zx9-abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab';
  readonly guildId = '1100000000000000001';
  readonly channelId = '1200000000000000001';
  type = 1;
  deleted = false;
  readonly messages: FakeDiscordMessage[] = [];
  readonly calls: { step: Step; query: Record<string, string>; payload: Record<string, unknown> }[] = [];
  private readonly script = new Map<Step, Scripted[]>();
  private seq = 1400000000000000000n;

  get url(): string { return `https://discord.com/api/webhooks/${this.webhookId}/${this.token}`; }
  fail(step: Step, ...outcomes: Scripted[]): void { this.script.set(step, [...(this.script.get(step) ?? []), ...outcomes]); }
  steps(): Step[] { return this.calls.map((c) => c.step); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin === 'https://storage.example.test') {
      const type = url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/png';
      return new Response(new Uint8Array(4096), { status: 200, headers: { 'content-type': type } });
    }
    const base = new URL(DISCORD_API).pathname;
    const m = new RegExp(`^${base}/webhooks/(\\d+)/([^/]+)(/messages/(\\d+))?$`).exec(url.pathname);
    if (url.origin !== 'https://discord.com' || !m) return json(404, { message: '404: Not Found', code: 0 });
    if (this.deleted || m[1] !== this.webhookId) return json(404, { message: 'Unknown Webhook', code: 10015 });
    if (m[2] !== this.token) return json(401, { message: 'Invalid Webhook Token', code: 50027 });
    const method = init?.method ?? 'GET';
    const step: Step = m[4] ? (method === 'DELETE' ? 'delete_message' : 'get_message') : method === 'POST' ? 'execute' : 'get_webhook';
    let payload: Record<string, unknown> = {};
    const files: { name: string; type: string; size: number }[] = [];
    if (init?.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        if (k === 'payload_json') payload = JSON.parse(String(v)) as Record<string, unknown>;
        else if (typeof v !== 'string') files.push({ name: k, type: v.type, size: v.size });
      }
    } else if (typeof init?.body === 'string') payload = JSON.parse(init.body) as Record<string, unknown>;
    this.calls.push({ step, query: Object.fromEntries(url.searchParams), payload });
    const s = this.script.get(step)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {});
    const res = this.route(step, m[4], url.searchParams.get('wait') === 'true', payload, files);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}) : res;
  };

  private route(step: Step, messageId: string | undefined, wait: boolean, p: Record<string, unknown>, files: { name: string; type: string; size: number }[]): Response {
    if (step === 'get_webhook') {
      return json(200, { id: this.webhookId, type: this.type, guild_id: this.guildId, channel_id: this.channelId, name: 'Own Your Post', avatar: null, token: this.token, application_id: null });
    }
    const out = (msg: FakeDiscordMessage) => ({ id: msg.id, channel_id: this.channelId, webhook_id: this.webhookId, content: msg.content ?? '', timestamp: '2026-12-02T15:00:00.000000+00:00', attachments: msg.files.map((f, i) => ({ id: String(i), filename: f.name })) });
    if (step === 'delete_message') {
      const i = this.messages.findIndex((x) => x.id === messageId);
      if (i < 0) return json(404, { message: 'Unknown Message', code: 10008 });
      this.messages.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    if (step === 'get_message') {
      const msg = this.messages.find((x) => x.id === messageId);
      return msg ? json(200, out(msg)) : json(404, { message: 'Unknown Message', code: 10008 });
    }
    const content = typeof p.content === 'string' ? p.content : undefined;
    if (!content && !files.length) return json(400, { message: 'Cannot send an empty message', code: 50006 });
    if (content && content.length > 2000) return json(400, { message: 'Invalid Form Body', code: 50035, errors: { content: { _errors: [{ code: 'BASE_TYPE_MAX_LENGTH', message: 'Must be 2000 or fewer in length.' }] } } });
    if (files.length > 10) return json(400, { message: 'Maximum number of attachments in a message reached (10)', code: 30015 });
    const msg: FakeDiscordMessage = { id: String(++this.seq), files, attachments: (p.attachments as Record<string, unknown>[]) ?? [], allowedMentions: p.allowed_mentions, ...(content ? { content } : {}) };
    this.messages.push(msg);
    return wait ? json(200, out(msg)) : new Response(null, { status: 204 });
  }
}
