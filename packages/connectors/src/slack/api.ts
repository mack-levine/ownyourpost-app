// Minimal Slack Web API client for a bot token. Platform notes: docs/platforms/slack.md (2026-12-02).
// Every method is called with a form body and the token in the Authorization header.
import type { Fetch } from '../bluesky/xrpc';
import { ApiError, readBody, API_TIMEOUT_MS, retryAfterHeader, type Kind } from '../webapi';

export const SLACK_API = 'https://slack.com/api';
export const SLACK_SCOPES = ['chat:write', 'files:write'] as const;

const TOKEN = /^xoxb-[A-Za-z0-9-]{10,250}$/;
export const isSlackBotToken = (t: string) => TOKEN.test(t.trim());
/** A channel's ID as Slack shows it under the channel's details: C... for public, G... for older private ones. */
export const isSlackChannelId = (c: string) => /^[CG][A-Z0-9]{6,20}$/.test(c.trim());

const AUTH = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'no_permission_app_uninstalled', 'team_access_not_granted']);
const PERMISSION = new Set(['missing_scope', 'not_in_channel', 'restricted_action', 'posting_to_channel_denied', 'ekm_access_denied', 'no_permission', 'restricted_action_read_only_channel', 'restricted_action_thread_only_channel', 'restricted_action_non_threadable_channel']);
const GONE = new Set(['channel_not_found', 'is_archived']);
const RATE = new Set(['ratelimited', 'rate_limited']);
const INVALID = new Set(['msg_too_long', 'no_text', 'invalid_blocks', 'msg_blocks_too_long', 'too_many_attachments', 'invalid_arguments', 'invalid_arg_name', 'alt_txt_too_large']);
const SERVER = new Set(['fatal_error', 'internal_error', 'service_unavailable', 'request_timeout']);

function kindFor(status: number, error: string): Kind {
  if (AUTH.has(error)) return 'auth';
  if (PERMISSION.has(error)) return 'permission';
  if (GONE.has(error)) return 'gone';
  if (RATE.has(error) || status === 429) return 'rate';
  if (error === 'file_upload_size_restricted' || error === 'storage_limit_reached' || status === 413) return 'too_big';
  if (INVALID.has(error)) return 'invalid';
  if (SERVER.has(error) || status >= 500) return 'server';
  return 'unknown';
}

/** Calls one method. Throws ApiError when Slack answers ok: false or with an HTTP error. */
export async function slackApi<T>(http: Fetch, token: string, method: string, fields: Record<string, string | undefined>, now = Date.now()): Promise<T> {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.set(k, v);
  const res = await http(`${SLACK_API}/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token.trim()}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  const body = (await readBody(res) ?? {}) as { ok?: unknown; error?: unknown };
  if (res.ok && body.ok === true) return body as T;
  // A success code with an answer we cannot read is not a refusal: the post may be up.
  if (res.ok && body.ok !== false) throw new Error('Slack answered in a shape we could not read');
  const error = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`;
  throw new ApiError(res.status, error, error, kindFor(res.status, error), res.status === 429 || RATE.has(error) ? retryAfterHeader(res.headers, now) : undefined);
}

/** Sends a file's bytes to the address files.getUploadURLExternal gave. Only Slack's own hosts are sent to. */
export async function slackUpload(http: Fetch, uploadUrl: string, data: Blob, timeoutMs = 180_000): Promise<void> {
  let u: URL;
  try { u = new URL(uploadUrl); } catch { throw new ApiError(502, 'bad_upload_url', 'Slack gave an upload address we could not read', 'server'); }
  if (u.protocol !== 'https:' || !(u.hostname === 'slack.com' || u.hostname.endsWith('.slack.com'))) {
    throw new ApiError(502, 'bad_upload_url', 'Slack gave an upload address that is not on slack.com', 'server');
  }
  const res = await http(u.toString(), { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: data, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  await res.text().catch(() => '');
  if (!res.ok) throw new ApiError(res.status, `upload HTTP ${res.status}`, 'the file upload was refused', res.status === 413 ? 'too_big' : res.status >= 500 ? 'server' : 'invalid');
}

export interface SlackWorkspace { teamId: string; team?: string; botUserId?: string }
export type SlackProblem = 'bad_token' | 'bad_channel' | 'down';
export class SlackCheckError extends Error {
  constructor(readonly problem: SlackProblem) { super(problem); this.name = 'SlackCheckError'; }
}

/** Checks a bot token with auth.test. Whether the bot is in the channel shows on the first post. */
export async function checkSlackToken(o: { botToken: string; channelId: string; fetch?: Fetch }): Promise<SlackWorkspace> {
  if (!isSlackBotToken(o.botToken)) throw new SlackCheckError('bad_token');
  if (!isSlackChannelId(o.channelId)) throw new SlackCheckError('bad_channel');
  let me: { team_id?: unknown; team?: unknown; user_id?: unknown; bot_id?: unknown };
  try {
    me = await slackApi(o.fetch ?? fetch, o.botToken, 'auth.test', {});
  } catch (e) {
    throw new SlackCheckError(e instanceof ApiError && e.kind !== 'server' && e.kind !== 'rate' ? 'bad_token' : 'down');
  }
  if (typeof me.team_id !== 'string' || typeof me.bot_id !== 'string') throw new SlackCheckError('bad_token');
  return { teamId: me.team_id, ...(typeof me.team === 'string' ? { team: me.team } : {}), ...(typeof me.user_id === 'string' ? { botUserId: me.user_id } : {}) };
}
