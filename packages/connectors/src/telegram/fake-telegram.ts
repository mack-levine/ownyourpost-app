// An in-memory Telegram Bot API behind a fetch function, for contract tests. Shapes follow the Bot API docs
// as read on 2026-12-02 (docs/platforms/telegram.md); nothing here has been compared with a real answer yet.
import type { Fetch } from '../bluesky/xrpc';
import { TELEGRAM_API } from './api';

type Method = 'getMe' | 'getChat' | 'getChatMember' | 'sendMessage' | 'sendPhoto' | 'sendVideo' | 'sendMediaGroup' | 'deleteMessage';
interface Scripted { status: number; body?: unknown; afterWrite?: boolean; throw?: boolean }
export interface FakeMessage { message_id: number; text?: string; caption?: string; kind: 'text' | 'photo' | 'video'; group?: number }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (error_code: number, description: string, extra: Record<string, unknown> = {}) => json(error_code, { ok: false, error_code, description, ...extra });

export class FakeTelegram {
  readonly token = '7123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_x';
  readonly botId = 7123456789;
  readonly chatId = -1001234567890;
  chatUsername: string | undefined = 'pinehillpottery';
  chatType = 'channel';
  botStatus: 'administrator' | 'member' | 'left' = 'administrator';
  canPost = true;
  readonly messages: FakeMessage[] = [];
  readonly calls: { method: Method; fields: Record<string, unknown>; files: { name: string; type: string; size: number }[] }[] = [];
  private readonly script = new Map<Method, Scripted[]>();
  private seq = 40;

  fail(method: Method, ...outcomes: Scripted[]): void { this.script.set(method, [...(this.script.get(method) ?? []), ...outcomes]); }
  methods(): Method[] { return this.calls.map((c) => c.method); }

  readonly fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin === 'https://storage.example.test') {
      const type = url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg';
      return new Response(new Uint8Array(2048), { status: 200, headers: { 'content-type': type } });
    }
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
    if (url.origin !== TELEGRAM_API || !m) return json(404, { ok: false, error_code: 404, description: 'Not Found' });
    if (m[1] !== this.token) return refuse(401, 'Unauthorized');
    const method = m[2] as Method;
    const fields: Record<string, unknown> = {};
    const files: { name: string; type: string; size: number }[] = [];
    if (init?.body instanceof FormData) {
      for (const [k, v] of init.body.entries()) {
        if (typeof v === 'string') fields[k] = v;
        else files.push({ name: k, type: v.type, size: v.size });
      }
    } else if (typeof init?.body === 'string') Object.assign(fields, JSON.parse(init.body));
    this.calls.push({ method, fields, files });
    const s = this.script.get(method)?.shift();
    if (s?.throw && !s.afterWrite) throw new TypeError('fetch failed');
    if (s && !s.afterWrite) return json(s.status, s.body ?? {});
    const res = this.route(method, fields, files);
    if (s?.throw) throw new TypeError('fetch failed');
    return s ? json(s.status, s.body ?? {}) : res;
  };

  private route(method: Method, f: Record<string, unknown>, files: { name: string; type: string; size: number }[]): Response {
    const ok = (result: unknown) => json(200, { ok: true, result });
    const chat = { id: this.chatId, type: this.chatType, title: "Pine Hill Pottery", ...(this.chatUsername ? { username: this.chatUsername } : {}) };
    if (method === 'getMe') return ok({ id: this.botId, is_bot: true, first_name: 'Pine Hill Poster', username: 'zip_poster_bot' });
    const known = String(f.chat_id) === String(this.chatId) || (this.chatUsername && String(f.chat_id).toLowerCase() === `@${this.chatUsername}`);
    if (!known) return refuse(400, 'Bad Request: chat not found');
    if (method === 'getChat') return ok(chat);
    if (method === 'getChatMember') {
      return ok(this.botStatus === 'administrator'
        ? { status: 'administrator', user: { id: this.botId, is_bot: true }, can_post_messages: this.canPost, can_edit_messages: true }
        : { status: this.botStatus, user: { id: this.botId, is_bot: true } });
    }
    if (this.botStatus !== 'administrator' || !this.canPost) return refuse(403, 'Forbidden: bot is not a member of the channel chat');
    const out = (msg: FakeMessage) => ({ message_id: msg.message_id, chat, date: 1_764_687_600, ...(msg.text ? { text: msg.text } : {}), ...(msg.caption ? { caption: msg.caption } : {}) });
    if (method === 'deleteMessage') {
      const i = this.messages.findIndex((x) => x.message_id === f.message_id);
      if (i < 0) return refuse(400, 'Bad Request: message to delete not found');
      this.messages.splice(i, 1);
      return ok(true);
    }
    const caption = typeof f.caption === 'string' ? f.caption : undefined;
    if (caption && caption.length > 1024) return refuse(400, 'Bad Request: message caption is too long');
    if (method === 'sendMessage') {
      const text = String(f.text ?? '');
      if (!text) return refuse(400, 'Bad Request: message text is empty');
      if (text.length > 4096) return refuse(400, 'Bad Request: message is too long');
      const msg: FakeMessage = { message_id: ++this.seq, text, kind: 'text' };
      this.messages.push(msg);
      return ok(out(msg));
    }
    if (method === 'sendPhoto' || method === 'sendVideo') {
      const field = method === 'sendPhoto' ? 'photo' : 'video';
      if (!files.some((x) => x.name === field)) return refuse(400, `Bad Request: there is no ${field} in the request`);
      const msg: FakeMessage = { message_id: ++this.seq, kind: field, ...(caption ? { caption } : {}) };
      this.messages.push(msg);
      return ok(out(msg));
    }
    const items = JSON.parse(String(f.media ?? '[]')) as { type: string; media: string; caption?: string }[];
    if (items.length < 2 || items.length > 10) return refuse(400, 'Bad Request: wrong number of media items');
    if (items.some((it) => !files.some((x) => `attach://${x.name}` === it.media))) return refuse(400, 'Bad Request: wrong file identifier/HTTP URL specified');
    const group = this.seq + 1;
    const sent = items.map((it) => {
      const msg: FakeMessage = { message_id: ++this.seq, kind: 'photo', group, ...(it.caption ? { caption: it.caption } : {}) };
      this.messages.push(msg);
      return out(msg);
    });
    return ok(sent);
  }
}
