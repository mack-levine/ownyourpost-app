// Minimal client for a Discord channel's incoming webhook. Platform notes: docs/platforms/discord.md
// (2026-12-02). The webhook's token is in its address, so no address is logged or put in an error.
import type { Fetch } from '../bluesky/xrpc';
import { ApiError, kindForStatus, readBody, API_TIMEOUT_MS, retryAfterHeader, type Kind } from '../webapi';

export const DISCORD_API = 'https://discord.com/api/v10';

export interface DiscordWebhook { id: string; token: string }

/** The id and token in a webhook address Discord gave, or null. Only Discord's own hosts are taken. */
export function parseDiscordWebhookUrl(raw: string): DiscordWebhook | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (!['discord.com', 'discordapp.com', 'ptb.discord.com', 'canary.discord.com'].includes(u.hostname)) return null;
  const m = /^\/api(?:\/v\d{1,2})?\/webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{20,100})\/?$/.exec(u.pathname);
  return m ? { id: m[1]!, token: m[2]! } : null;
}

// Discord's own codes that mean the webhook is gone or its token no longer works.
const GONE = new Set([10015, 50027]);
const TOO_BIG = new Set([40005, 50045]);

function kindFor(status: number, code: number | null): Kind {
  if (code !== null && GONE.has(code)) return 'gone';
  if ((code !== null && TOO_BIG.has(code)) || status === 413) return 'too_big';
  if (status === 404 || status === 401) return 'gone'; // "If a webhook returns a 404 status you should not attempt to use it again."
  if (status === 403) return 'permission';
  return kindForStatus(status);
}

export async function discordApi<T>(http: Fetch, hook: DiscordWebhook, path: string, init: { method?: 'GET' | 'POST' | 'DELETE'; body?: FormData | string; query?: Record<string, string>; timeoutMs?: number } = {}, now = Date.now()): Promise<T> {
  const url = new URL(`${DISCORD_API}/webhooks/${hook.id}/${hook.token}${path}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  const res = await http(url.toString(), {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    ...(typeof init.body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
    ...(init.body ? { body: init.body } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(init.timeoutMs ?? API_TIMEOUT_MS),
  });
  const body = await readBody(res);
  if (!res.ok) {
    const b = (body ?? {}) as { code?: unknown; message?: unknown; retry_after?: unknown };
    const code = typeof b.code === 'number' ? b.code : null;
    const wait = typeof b.retry_after === 'number' ? b.retry_after * 1000 : retryAfterHeader(res.headers, now);
    throw new ApiError(res.status, code === null ? `HTTP ${res.status}` : String(code), typeof b.message === 'string' ? b.message : '', kindFor(res.status, code),
      res.status === 429 ? wait : undefined);
  }
  return body as T;
}

export interface DiscordChannel { webhookId: string; guildId?: string; channelId: string; name?: string }
export type DiscordProblem = 'bad_webhook' | 'not_incoming' | 'down';
export class DiscordCheckError extends Error {
  constructor(readonly problem: DiscordProblem) { super(problem); this.name = 'DiscordCheckError'; }
}

/** Checks a webhook address with Get Webhook with Token, which needs no other sign-in. */
export async function checkDiscordWebhook(o: { url: string; fetch?: Fetch }): Promise<DiscordChannel & { token: string }> {
  const hook = parseDiscordWebhookUrl(o.url);
  if (!hook) throw new DiscordCheckError('bad_webhook');
  let w: { id?: unknown; type?: unknown; guild_id?: unknown; channel_id?: unknown; name?: unknown };
  try {
    w = await discordApi(o.fetch ?? fetch, hook, '');
  } catch (e) {
    throw new DiscordCheckError(e instanceof ApiError && !['server', 'rate'].includes(e.kind) ? 'bad_webhook' : 'down');
  }
  if (w?.id !== hook.id || typeof w.channel_id !== 'string') throw new DiscordCheckError('bad_webhook');
  if (w.type !== 1) throw new DiscordCheckError('not_incoming');
  return {
    webhookId: hook.id, token: hook.token, channelId: w.channel_id,
    ...(typeof w.guild_id === 'string' ? { guildId: w.guild_id } : {}),
    ...(typeof w.name === 'string' ? { name: w.name } : {}),
  };
}
