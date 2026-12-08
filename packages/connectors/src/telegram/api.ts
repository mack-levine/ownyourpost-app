// Minimal Telegram Bot API client. Platform notes: docs/platforms/telegram.md (2026-12-02).
// The bot token is part of every request address, so no address is ever logged or put in an error.
import type { Fetch } from '../bluesky/xrpc';
import { ApiError, readBody, API_TIMEOUT_MS, type Kind } from '../webapi';

export const TELEGRAM_API = 'https://api.telegram.org';

/** A bot token as @BotFather gives it: the bot's number, a colon, then letters, digits, - and _. */
const TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,64}$/;
export const isBotToken = (t: string) => TOKEN.test(t.trim());

/** A channel as the owner names it: its public username (with or without @), or its number (-100...). */
export function telegramChatRef(handle: string): string | null {
  const h = handle.trim();
  if (/^-100\d{5,15}$/.test(h)) return h;
  const u = /^@?([a-z][a-z0-9_]{3,31})$/i.exec(h);
  return u ? `@${u[1]}` : null;
}

function kindFor(code: number, description: string): Kind {
  const d = description.toLowerCase();
  if (code === 401 || code === 404) return 'auth'; // Unauthorized, or a token Telegram does not know
  if (code === 429) return 'rate';
  if (code === 413 || d.includes('too big') || d.includes('too large')) return 'too_big';
  if (d.includes('chat not found') || d.includes('upgraded to a supergroup') || d.includes('chat was deleted')) return 'gone';
  if (code === 403 || d.includes('not enough rights') || d.includes('administrator rights') || d.includes('kicked')) return 'permission';
  if (code >= 500) return 'server';
  if (code === 400) return 'invalid';
  return 'unknown';
}

interface Answer<T> { ok?: unknown; result?: T; error_code?: unknown; description?: unknown; parameters?: { retry_after?: unknown } }

/** Calls one method. `fields` go as JSON, or as multipart when a file is among them. Throws ApiError on refusal. */
export async function telegramApi<T>(http: Fetch, token: string, method: string, fields: Record<string, unknown> | FormData, timeoutMs = API_TIMEOUT_MS): Promise<T> {
  if (!isBotToken(token)) throw new ApiError(401, 'bad_token', 'the saved bot token is not one Telegram would give', 'auth');
  const multipart = fields instanceof FormData;
  const res = await http(`${TELEGRAM_API}/bot${token.trim()}/${method}`, {
    method: 'POST',
    ...(multipart ? { body: fields } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = (await readBody(res) ?? {}) as Answer<T>;
  if (res.ok && body.ok === true) return body.result as T;
  // A success code with an answer we cannot read is not a refusal: the post may be up.
  if (res.ok && body.ok !== false) throw new Error('Telegram answered in a shape we could not read');
  const code = typeof body.error_code === 'number' ? body.error_code : res.status;
  const description = typeof body.description === 'string' ? body.description : '';
  const wait = typeof body.parameters?.retry_after === 'number' ? body.parameters.retry_after * 1000 : undefined;
  throw new ApiError(code, String(code), description, kindFor(code, description), wait);
}

export interface TelegramChannel {
  botId: string;
  botUsername?: string;
  /** The channel's number, as a string. */
  chatId: string;
  chatTitle?: string;
  /** The channel's public username without @, when it has one. */
  chatUsername?: string;
}

/** Why a bot token and channel cannot be used. */
export type TelegramProblem = 'bad_token' | 'chat_not_found' | 'not_channel' | 'not_admin' | 'down';
export class TelegramCheckError extends Error {
  constructor(readonly problem: TelegramProblem) { super(problem); this.name = 'TelegramCheckError'; }
}

/** Checks that the token is a bot's, the chat is a channel, and the bot is an administrator allowed to post there. */
export async function checkTelegramChannel(o: { botToken: string; chat: string; fetch?: Fetch }): Promise<TelegramChannel> {
  const http = o.fetch ?? fetch;
  const ref = telegramChatRef(o.chat);
  if (!ref) throw new TelegramCheckError('chat_not_found');
  if (!isBotToken(o.botToken)) throw new TelegramCheckError('bad_token');
  const problem = (e: unknown, fallback: TelegramProblem): TelegramCheckError => new TelegramCheckError(
    !(e instanceof ApiError) || e.kind === 'server' || e.kind === 'rate' ? 'down' : e.kind === 'auth' ? 'bad_token' : fallback);
  let me: { id?: unknown; username?: unknown; is_bot?: unknown };
  try { me = await telegramApi(http, o.botToken, 'getMe', {}); } catch (e) { throw problem(e, 'bad_token'); }
  if (typeof me?.id !== 'number' || me.is_bot !== true) throw new TelegramCheckError('bad_token');
  let chat: { id?: unknown; type?: unknown; title?: unknown; username?: unknown };
  try { chat = await telegramApi(http, o.botToken, 'getChat', { chat_id: ref }); } catch (e) { throw problem(e, 'chat_not_found'); }
  if (typeof chat?.id !== 'number') throw new TelegramCheckError('chat_not_found');
  if (chat.type !== 'channel') throw new TelegramCheckError('not_channel');
  let member: { status?: unknown; can_post_messages?: unknown };
  try { member = await telegramApi(http, o.botToken, 'getChatMember', { chat_id: chat.id, user_id: me.id }); } catch (e) { throw problem(e, 'not_admin'); }
  if (member?.status !== 'administrator' || member.can_post_messages !== true) throw new TelegramCheckError('not_admin');
  return {
    botId: String(me.id), chatId: String(chat.id),
    ...(typeof me.username === 'string' ? { botUsername: me.username } : {}),
    ...(typeof chat.title === 'string' ? { chatTitle: chat.title } : {}),
    ...(typeof chat.username === 'string' && chat.username ? { chatUsername: chat.username } : {}),
  };
}
