// Files from an agent's own disk, photos and videos, for the posting MCP server (lib/posts-mcp.ts, migration 0066).
// A tool call can't carry a video (MCP messages are capped at 300 KB here), so it goes in three steps:
//   1. start_upload: the agent says the file's name, type and size; it gets a signed link into the business's
//      folder and a signed ticket that records what was agreed.
//   2. The agent PUTs the file's bytes to the link (curl -T, or any HTTP client). The bytes never pass through
//      this server or the model.
//   3. finish_upload: the server checks the file that arrived (size, type from its first bytes, a photo's shape)
//      and records it, so its media id can go in create_post.
// No server-only imports, so the tests run it against a fake store and the real migrations.
import { createHash, randomUUID } from 'node:crypto';
import { checkFileType, planUpload, sniffFileType } from '@sentstamp/media/upload';
import { originalKey } from '@sentstamp/media/storage';
import { apiError, apiJson, businesses, keyForAccount, refusal, type ApiDeps, type ApiKey } from './api-v1';
import { imageInfo } from './image-size';
import { signTicket, verifyTicket, type UploadTicket } from './upload-ticket';

/** Storage and the ticket secret. Only the MCP route passes them. */
export interface UploadDeps {
  /** A link the file's bytes can be PUT to once, with the given content type. */
  presignPut(key: string, mime: string): Promise<string>;
  head(key: string): Promise<{ size: number } | null>;
  read(key: string): Promise<AsyncIterable<Uint8Array | Buffer | string>>;
  delete(key: string): Promise<unknown>;
  secret: string;
  /** Downloads one video from a public https address (lib/safe-fetch.ts), or null. For add_video_from_url. */
  fetchVideo?: (url: string) => Promise<{ bytes: Uint8Array } | null>;
}

export const UPLOAD_MIMES = ['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime'] as const;
export const MAX_PHOTO_BYTES = 4_000_000;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
/** The ticket lasts an hour; Supabase's signed upload link lasts two. */
const TICKET_TTL_SEC = 60 * 60;
// A ticket from an API key or app, never a person's browser ticket: userId names the key the file was planned for.
const owner = (keyId: string) => `api:${keyId}`;

const DUPLICATE_MEDIA = /duplicate key value violates unique constraint "media_assets_pkey"/;
// What api_add_upload raises, word for word. Only these mean its transaction rolled back.
const ADD_UPLOAD_REFUSALS = new Set(['unknown_key', 'read_only', 'upload_type', 'upload_too_big', 'photo_too_big', 'photo_shape', 'bad_duration', 'alt_too_long', 'bad_checksum', 'bad_storage_key']);
const KEY_REFUSALS = new Set(['unknown_key', 'read_only']);
const REFUSED_BY_DATABASE = /^(?:(?:22|23|42|P0)[0-9A-Z]{3}|40001|40P01)$/;

// C0 and C1 control characters and DEL, apart from tab, line feed and carriage return.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const isWhole = (v: unknown, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;

export interface StartArgs { filename: string; mime: string; bytes: unknown; accountId: string }

export async function startUpload(deps: ApiDeps, key: ApiKey, uploads: UploadDeps, args: StartArgs): Promise<Response> {
  const mime = args.mime.toLowerCase().trim();
  if (!(UPLOAD_MIMES as readonly string[]).includes(mime)) return refusal('upload_type');
  const video = mime.startsWith('video/');
  if (!isWhole(args.bytes, Number.MAX_SAFE_INTEGER)) return apiError(400, 'bad_arguments', 'bytes is the file\'s exact size in bytes, a whole number.');
  const bytes = args.bytes as number;
  if (bytes > (video ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES)) return refusal(video ? 'upload_too_big' : 'photo_too_big');
  const into = await keyForAccount(deps, key, args.accountId);
  if (into instanceof Response) return into;

  const planned = planUpload({ workspaceId: into.workspaceId, filename: args.filename, mime, bytes },
    { maxImageBytes: MAX_PHOTO_BYTES, maxVideoBytes: MAX_VIDEO_BYTES, multipartThreshold: MAX_VIDEO_BYTES + 1 });
  if (!planned.ok) return apiError(422, planned.error.code, `${planned.error.message}. Give the file's real name, with an extension that matches its type.`);
  const plan = planned.plan;
  let url: string;
  try {
    url = await uploads.presignPut(plan.key, plan.mime);
  } catch {
    return apiError(502, 'storage_failed', 'Own Your Post could not make an upload link. Try again.');
  }
  const ticket: UploadTicket = {
    workspaceId: into.workspaceId, userId: owner(into.keyId), assetId: plan.assetId, key: plan.key, mime: plan.mime,
    kind: plan.kind, bytes: plan.bytes, method: 'single', exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SEC,
  };
  return apiJson({
    upload: {
      mediaId: plan.assetId,
      ticket: signTicket(ticket, uploads.secret),
      url,
      method: 'PUT',
      headers: { 'content-type': plan.mime },
      expiresInSeconds: TICKET_TTL_SEC,
      next: `PUT the file's bytes to url with that content-type (for example: curl -sS -X PUT -H "content-type: ${plan.mime}" --data-binary @FILE "URL"), then call finish_upload with ticket.`,
    },
  }, 201);
}

export interface FinishArgs { ticket: string; altText: string; width?: unknown; height?: unknown; durationMs?: unknown }

export async function finishUpload(deps: ApiDeps, key: ApiKey, uploads: UploadDeps, args: FinishArgs): Promise<Response> {
  const t = verifyTicket(args.ticket, uploads.secret);
  // The ticket must be this caller's, for a business it still covers.
  const biz = t ? businesses(key).find((b) => b.workspaceId === t.workspaceId && owner(b.keyId) === t.userId) : undefined;
  if (!t || !biz || t.method !== 'single') return apiError(403, 'upload_expired', 'This upload ticket is not valid or has expired (they last an hour). Call start_upload again.');
  for (const f of ['width', 'height'] as const) {
    if (args[f] !== undefined && !isWhole(args[f], 20_000)) return apiError(400, 'bad_arguments', `${f} is a whole number of pixels from 1 to 20,000.`);
  }
  if (args.durationMs !== undefined && !isWhole(args.durationMs, 86_400_000)) return refusal('bad_duration');
  const video = t.kind === 'video';
  if (!video && args.durationMs !== undefined) return refusal('bad_duration');
  const alt = args.altText.trim();
  if (CONTROL.test(alt)) return refusal('alt_bad_characters');   // Postgres cannot store a NUL

  // Already saved by an earlier call for this ticket: answer with it and leave the file alone.
  // A failed lookup stops here, before anything below can remove a file an earlier call saved.
  const earlier = await savedMedia(deps, biz.keyId, t.assetId);
  if ('error' in earlier) {
    return KEY_REFUSALS.has(earlier.error) ? refusal(earlier.error) : apiError(500, 'server_error', 'Could not check this upload. Try finish_upload again.');
  }
  if (earlier.row) return asMedia(t.assetId, earlier.row);

  let head: { size: number } | null;
  try {
    head = await uploads.head(t.key);
  } catch {
    return apiError(502, 'storage_failed', 'Own Your Post could not check the upload. Try finish_upload again.');
  }
  if (!head) return apiError(409, 'upload_missing', 'No file has arrived for this ticket yet. PUT the file to the upload link first, then call finish_upload again.');
  const drop = () => uploads.delete(t.key).catch(() => undefined);
  if (head.size !== t.bytes) {
    await drop();
    return apiError(422, 'upload_incomplete', `The file that arrived is ${head.size} bytes, not the ${t.bytes} start_upload was told. It was removed. Call start_upload again with the exact size.`);
  }

  // Read it once: the checksum, the first bytes for its type, and all of a photo for its shape.
  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  let seen = 0;
  try {
    for await (const c of await uploads.read(t.key)) {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array | string);
      seen += b.length;
      if (seen > t.bytes) break;
      hash.update(b);
      if (!video || seen - b.length < 64) chunks.push(b);
    }
  } catch {
    return apiError(502, 'storage_failed', 'Own Your Post could not read the upload. Try finish_upload again.');
  }
  if (seen !== t.bytes) {
    await drop();
    return apiError(422, 'upload_incomplete', 'The file did not arrive complete. It was removed. Call start_upload again.');
  }
  const start = new Uint8Array(Buffer.concat(chunks));
  if (!checkFileType(t.mime, start.subarray(0, 64)).ok) {
    await drop();
    return apiError(415, 'upload_wrong_type', `That file is not a ${t.mime} file inside. It was removed. Call start_upload with its real type.`);
  }
  let width = args.width as number | undefined;
  let height = args.height as number | undefined;
  if (!video) {
    const info = imageInfo(start);
    if (!info || info.mime !== t.mime) {
      await drop();
      return refusal('photo_shape');
    }
    ({ width, height } = info);   // a photo's own header wins over what the caller said
  }

  const durationMs = video ? (args.durationMs as number | undefined) ?? null : null;
  const saved = await record(deps, biz.keyId, { assetId: t.assetId, key: t.key, mime: t.mime, bytes: t.bytes, width: width ?? null, height: height ?? null, durationMs, checksum: hash.digest('hex'), alt }, drop);
  if (saved) return saved;
  // Answer with what is saved, not what this call sent: a repeated finish_upload keeps the first call's details.
  const after = await savedMedia(deps, biz.keyId, t.assetId);
  return 'row' in after && after.row ? asMedia(t.assetId, after.row) : apiError(500, 'server_error', 'The file was saved, but its details could not be read back. Call finish_upload again.');
}

/** The saved row for a media id, { row: null } when there is none, or { error } when it could not be looked up. */
async function savedMedia(deps: ApiDeps, keyId: string, assetId: string): Promise<{ row: Record<string, unknown> | null } | { error: string }> {
  const { data, error } = await deps.rpc('api_media_info', { p_key_id: keyId, p_ids: [assetId] });
  if (error) return { error: error.message };
  if (data !== null && !Array.isArray(data)) return { error: 'bad_answer' };
  return { row: (data?.[0] as Record<string, unknown> | undefined) ?? null };
}

const asMedia = (id: string, row: Record<string, unknown>) => apiJson({
  media: {
    id, mime: row.mime, bytes: row.bytes, width: row.width ?? null, height: row.height ?? null,
    durationMs: row.durationMs ?? null, altText: row.altText ?? null,
  },
}, 201);

interface Row { assetId: string; key: string; mime: string; bytes: number; width: number | null; height: number | null; durationMs: number | null; checksum: string; alt: string }

/** Records a stored file with api_add_upload. Returns null when saved, or the refusal to send. */
async function record(deps: ApiDeps, keyId: string, r: Row, drop: () => Promise<unknown>): Promise<Response | null> {
  const register = () => deps.rpc('api_add_upload', {
    p_key_id: keyId, p_asset_id: r.assetId, p_storage_key: r.key, p_mime: r.mime, p_bytes: r.bytes,
    p_width: r.width, p_height: r.height, p_duration_ms: r.durationMs, p_checksum: r.checksum, p_alt: r.alt,
  });
  let { error } = await register();
  // Called twice for one ticket: the first call already saved it.
  if (error && DUPLICATE_MEDIA.test(error.message)) error = null;
  const refusedFirst = !!error && (ADD_UPLOAD_REFUSALS.has(error.message) || REFUSED_BY_DATABASE.test(error.code ?? ''));
  if (error && !refusedFirst) {
    // A lost answer: trying again with the same id settles whether the first try saved the row.
    ({ error } = await register());
    if (error && DUPLICATE_MEDIA.test(error.message)) error = null;
  }
  if (!error) return null;
  // Only a refusal of the file itself proves this file has no row; after any other failure the file stays. A refused
  // key (revoked between calls) says nothing about an earlier call's row, so the file stays then too.
  if (refusedFirst && !KEY_REFUSALS.has(error.message)) await drop();
  return refusal(error.message);
}

export interface VideoFromUrlArgs { url: string; accountId: string; altText: string; width?: unknown; height?: unknown; durationMs?: unknown }

/** add_video_from_url: one MP4 or MOV, up to 50 MB, copied from a public https address into the business's library. */
export async function addVideoFromUrl(deps: ApiDeps, key: ApiKey, uploads: UploadDeps, args: VideoFromUrlArgs): Promise<Response> {
  for (const f of ['width', 'height'] as const) {
    if (args[f] !== undefined && !isWhole(args[f], 20_000)) return apiError(400, 'bad_arguments', `${f} is a whole number of pixels from 1 to 20,000.`);
  }
  if (args.durationMs !== undefined && !isWhole(args.durationMs, 86_400_000)) return refusal('bad_duration');
  const alt = args.altText.trim();
  if (CONTROL.test(alt)) return refusal('alt_bad_characters');
  if (!deps.store || !uploads.fetchVideo) return apiError(500, 'server_error', 'Adding videos from a web address is not set up here.');
  const into = await keyForAccount(deps, key, args.accountId);
  if (into instanceof Response) return into;
  const got = await uploads.fetchVideo(args.url);
  if (!got) {
    return apiError(422, 'video_not_fetched', 'That address did not give back a video under 50 MB within 60 seconds. Use a public https link that opens the file itself, with no redirect. For a file on your disk, use start_upload.');
  }
  const sniffed = sniffFileType(got.bytes.subarray(0, 64));
  if (sniffed !== 'video/mp4' && sniffed !== 'video/quicktime') return apiError(415, 'upload_wrong_type', 'That address gave back something that is not an MP4 or MOV video.');
  const assetId = randomUUID();
  const storageKey = originalKey(into.workspaceId, assetId, `api.${sniffed === 'video/mp4' ? 'mp4' : 'mov'}`);
  const drop = () => deps.store!.delete(storageKey).catch(() => undefined);
  try {
    await deps.store.put(storageKey, got.bytes, { contentType: sniffed });
  } catch {
    await drop();
    return apiError(502, 'storage_failed', 'The video could not be stored, or Own Your Post could not confirm it was. No media id was made. Try again.');
  }
  const durationMs = (args.durationMs as number | undefined) ?? null;
  const width = (args.width as number | undefined) ?? null;
  const height = (args.height as number | undefined) ?? null;
  const saved = await record(deps, into.keyId, {
    assetId, key: storageKey, mime: sniffed, bytes: got.bytes.length, width, height, durationMs,
    checksum: createHash('sha256').update(got.bytes).digest('hex'), alt,
  }, drop);
  if (saved) return saved;
  return apiJson({ media: { id: assetId, mime: sniffed, bytes: got.bytes.length, width, height, durationMs, altText: alt || null } }, 201);
}
