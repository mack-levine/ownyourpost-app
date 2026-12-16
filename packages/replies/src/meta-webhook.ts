// Instagram comment webhooks for native replies. Platform notes: docs/platforms/instagram-replies.md (read 2026-12-16).
//
// Order matters: size cap, then the signature over the raw bytes (X-Hub-Signature-256, HMAC-SHA256 with the app
// secret, compared in constant time), and only then is the body parsed. Nothing here logs a body, a comment, a name
// or an id. The commenter's id is kept only as a keyed hash, scoped to the Instagram account.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { commentWord } from './keyword';

export const MAX_WEBHOOK_BYTES = 256 * 1024;

/** The GET handshake Meta makes when the callback is saved. Returns the challenge to echo, or null to refuse. */
export function verifyChallenge(params: URLSearchParams, verifyToken: string): string | null {
  if (!verifyToken || params.get('hub.mode') !== 'subscribe') return null;
  const got = Buffer.from(params.get('hub.verify_token') ?? '');
  const want = Buffer.from(verifyToken);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const challenge = params.get('hub.challenge') ?? '';
  return /^[A-Za-z0-9._-]{1,128}$/.test(challenge) ? challenge : null;
}

/** True when the raw body was signed with the app secret. */
export function signatureValid(raw: Uint8Array, header: string | null, appSecret: string): boolean {
  if (!appSecret || !header || raw.byteLength > MAX_WEBHOOK_BYTES) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!m) return false;
  const want = createHmac('sha256', appSecret).update(raw).digest();
  const got = Buffer.from(m[1]!, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** One comment as stored: ids as strings, no text beyond the one word it could match. */
export interface CommentEvent {
  account: string;
  comment: string;
  media: string;
  actorHash: string;
  parent: string | null;
  word: string | null;
  fromOwner: boolean;
  createdAt: string | null;
}

export interface ParsedWebhook { comments: CommentEvent[]; skipped: number }

const ID = /^[0-9]{1,30}$/;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : '');

/** Keyed hash of a commenter, scoped to the account, so the same person on another account is a different value. */
export const actorHash = (key: string, account: string, actor: string) => createHmac('sha256', key).update(`ig:${account}:${actor}`).digest('hex');

/**
 * Reads a signed webhook body. Throws on anything malformed (the route answers 400). Unsupported objects, fields,
 * ads, Live and malformed changes inside an otherwise good batch are counted as skipped, never stored.
 */
export function parseWebhook(raw: Uint8Array, actorKey: string): ParsedWebhook {
  let body: unknown;
  try { body = JSON.parse(Buffer.from(raw).toString('utf8')); } catch { throw new Error('not JSON'); }
  const b = body as { object?: unknown; entry?: unknown };
  if (!b || typeof b !== 'object' || b.object !== 'instagram' || !Array.isArray(b.entry)) throw new Error('not an Instagram webhook');
  const comments: CommentEvent[] = [];
  let skipped = 0;
  for (const entry of b.entry.slice(0, 1000) as { id?: unknown; changes?: unknown }[]) {
    const account = str(entry?.id);
    if (!ID.test(account) || !Array.isArray(entry?.changes)) { skipped++; continue; }
    for (const ch of entry.changes.slice(0, 1000) as { field?: unknown; value?: unknown }[]) {
      if (ch?.field !== 'comments' || !ch.value || typeof ch.value !== 'object') { skipped++; continue; }
      const v = ch.value as Record<string, unknown>;
      const from = (v.from ?? {}) as Record<string, unknown>;
      const media = (v.media ?? {}) as Record<string, unknown>;
      const comment = str(v.id); const mediaId = str(media.id); const actor = str(from.id);
      const type = typeof media.media_product_type === 'string' ? media.media_product_type : '';
      // Feed posts and Reels only. Ads (an ad_id on the media) and anything else are left alone.
      if (!ID.test(comment) || !ID.test(mediaId) || !ID.test(actor) || (type && type !== 'FEED' && type !== 'REELS') || media.ad_id != null) { skipped++; continue; }
      const parent = str(v.parent_id);
      comments.push({
        account, comment, media: mediaId, actorHash: actorHash(actorKey, account, actor),
        parent: parent && ID.test(parent) ? parent : null,
        word: typeof v.text === 'string' ? commentWord(v.text) : null,
        fromOwner: actor === account,
        createdAt: null, // not in Meta's comments webhook; read by the worker (native.ts)
      });
    }
  }
  return { comments, skipped };
}
