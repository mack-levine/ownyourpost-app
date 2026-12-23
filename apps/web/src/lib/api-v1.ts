// The public REST API, version 1 (migration 0042, docs/api.md). Route handlers under app/api/v1 are thin:
// they pass the request and the service-role client here. Every rule that protects a business (the key's
// scope and limits, approvals, holds, child consent, TikTok's terms) lives in the database functions; this
// file reads the request, picks each platform's post type, checks captions early and words the answers.
// No server-only imports, so the tests run it against a fake database.
import { createHash, randomUUID } from 'node:crypto';
import { getCapabilities, handlesFor, resolveTags, validateTarget, type Platform, type PlatformCapabilities, type PostType, type Rendition, type TaggedPerson } from '@sentstamp/connectors';
import { imageInfo } from './image-size';
import { leavesLinksOut, linksOf } from './match-wording';
import { videoPostType } from './video-post-type';

// code is Postgres's or PostgREST's own error code; empty or missing when no answer came back.
export type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
export interface MediaStore {
  put(key: string, bytes: Uint8Array, opts: { contentType: string }): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}
/**
 * verified: a key the caller already checked and counted for this call (the MCP server does), so it is not counted twice.
 * verifyToken: checks an OAuth access token with Supabase Auth (lib/oauth-token.ts). Only the MCP server passes it, so
 * only /mcp takes OAuth tokens. It answers the person and app the token was signed for, null for a token that is not
 * valid, or 'unavailable' when the check itself failed.
 * fetchImage: downloads one picture from a public https address (lib/safe-fetch.ts safeImage), or null when the address
 * does not give back a picture. Only the MCP server passes it, for add_photo_from_url.
 */
export interface ApiDeps { rpc: Rpc; store?: MediaStore; now?: () => Date; verified?: ApiKey; verifyToken?: VerifyToken; fetchImage?: FetchImage }
export type FetchImage = (url: string) => Promise<{ bytes: Uint8Array } | null>;
/**
 * `app` is set when the caller is a connected app (OAuth sign-in), not a pasted key. `keys` is every business the app
 * was approved for (migration 0062), one key row each; keyId and workspaceId are the one the call was counted against.
 */
export interface ApiKey { keyId: string; workspaceId: string; scope: 'read' | 'read_write'; app?: true; keys?: Business[] }
export interface Business { keyId: string; workspaceId: string }
export type VerifyToken = (token: string) => Promise<{ userId: string; clientId: string } | null | 'unavailable'>;

export const KEY_PATTERN = /^sst_[A-Za-z0-9_-]{43}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
export const MAX_UPLOAD_BYTES = 4_000_000;
export const MAX_JSON_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const DAY_MS = 86_400_000;

const HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };

export function apiError(status: number, code: string, message: string, extra: Record<string, string> = {}): Response {
  return Response.json({ error: { code, message } }, { status, headers: { ...HEADERS, ...extra } });
}
export const apiJson = (body: unknown, status = 200): Response => Response.json(body, { status, headers: HEADERS });

// Database refusals, in the words a developer reads. The first match wins, so longer codes come first.
const REFUSALS: [string, number, string][] = [
  ['unknown_key', 401, 'This key is not valid. It may have been revoked.'],
  ['read_only', 403, 'This key can only read. Make a read and write key in Settings, API and webhooks.'],
  ['owner_must_approve', 409, 'This business has everything wait for the owner, and a person has approved or scheduled part of this post. Change it in Own Your Post.'],
  ['tiktok_needs_person', 422, 'This TikTok account posts from Own Your Post, which needs a person to agree to TikTok\'s terms. Make the post in Own Your Post.'],
  ['child_consent_needed', 422, 'This business asks a person to confirm, in Own Your Post, that no child appears in a photo or that a parent said yes. Do that in Own Your Post first.'],
  ['platform_blocked', 422, 'This business never posts to one of those platforms.'],
  ['time_in_past', 422, 'scheduledAt has passed. Pick a later time.'],
  ['bad_timezone', 500, 'The business\'s time zone could not be read.'],
  ['unknown_account', 422, 'One of those accounts is not in this business.'],
  ['too_many_accounts', 422, 'A post goes to at most 20 accounts.'],
  ['no_accounts', 422, 'Pick at least one account.'],
  ['unknown_photo', 422, 'One of those media ids is not in this business.'],
  ['too_many_photos_bluesky', 422, 'Bluesky takes up to 4 photos in one post.'],
  ['x_photos_auto', 422, 'X takes up to 4 photos in one post (JPEG, PNG or WebP, up to 5 MB each), or one GIF on its own.'],
  ['linkedin_one_item', 422, 'Own Your Post posts one photo or one video to LinkedIn.'],
  ['linkedin_photo_auto', 422, 'LinkedIn takes a JPEG, PNG or GIF photo, up to 10 MB.'],
  ['linkedin_video_auto', 422, 'LinkedIn takes one MP4 video, 3 seconds to 30 minutes, up to 50 MB.'],
  ['x_video_auto', 422, 'X takes one MP4 video on its own, 0.5 seconds to 20 minutes, at most 1920 pixels on each side.'],
  ['too_many_photos', 422, 'A post takes up to 10 photos.'],
  ['photos_hand_posted_only', 422, 'Own Your Post publishes photos by itself only to Bluesky, Threads, Instagram, Facebook, Mastodon, Telegram, Discord and Slack so far.'],
  ['photo_jpeg_instagram', 422, 'Instagram takes JPEG photos only.'],
  ['photo_shape_instagram', 422, 'A photo is the wrong shape for Instagram: no taller than 4:5 and no wider than 1.91:1.'],
  ['one_video_alone', 422, 'Add one video on its own, without photos.'],
  ['video_type_auto', 422, 'Own Your Post publishes MP4 videos by itself (MOV also on Instagram, Mastodon, Discord and Slack).'],
  ['video_length_auto', 422, 'The video is the wrong length. Instagram takes 3 seconds to 15 minutes, Facebook 3 to 90 seconds.'],
  ['video_shape_auto', 422, 'Facebook takes upright 9:16 videos only.'],
  ['photo_type_auto', 422, 'For posts Own Your Post sends by itself, photos must be JPEG or PNG.'],
  ['photo_too_big_auto', 422, 'A photo is too big for a post Own Your Post sends by itself.'],
  ['photo_shape_auto', 422, 'A photo is too long and thin for an account Own Your Post publishes to by itself.'],
  ['empty_caption', 422, 'caption is empty.'],
  ['caption_too_long', 422, 'caption is over 10,000 characters.'],
  ['bad_caption', 422, 'An account\'s own caption must be text of at most 10,000 characters.'],
  ['bad_post_type', 422, 'That post type is not one Own Your Post can hold.'],
  ['unknown_post', 404, 'No such post in this business.'],
  ['post_in_flight', 409, 'Part of this post is going out right now, so it can\'t be cancelled.'],
  ['nothing_waiting', 409, 'Nothing on this post is still waiting, so there is nothing to cancel.'],
  ['post_changed', 409, 'Someone changed this post just now. Read it again and retry.'],
  ['bad_range', 400, 'from must be before to, at most 93 days apart.'],
  ['photo_type', 415, 'Send a JPEG or PNG.'],
  ['photo_too_big', 413, 'The file is over 4,000,000 bytes.'],
  ['alt_too_long', 422, 'alt is over 1,000 characters.'],
  ['upload_type', 415, 'Upload a JPEG or PNG photo, or an MP4 or MOV video.'],
  ['upload_too_big', 413, 'A video can be up to 50 MB (52,428,800 bytes), a photo up to 4,000,000 bytes.'],
  ['bad_duration', 422, 'durationMs is a video\'s length in milliseconds, a whole number from 1 to 86,400,000.'],
  ['alt_bad_characters', 422, 'alt has a control character in it, such as a NUL. Send plain text; tabs and line breaks are fine.'],
];

export function refusal(message: string | undefined): Response {
  const hit = REFUSALS.find(([code]) => (message ?? '').includes(code));
  return hit ? apiError(hit[1], hit[0], hit[2]) : apiError(500, 'server_error', 'That did not work. Nothing changed. Try again.');
}

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

// A connected app has no key to remake. Approving it again skips the picker while its connection stands, so the
// person revokes it first (oauth/consent/page.tsx).
const readOnly = (app: boolean | undefined) => app
  ? apiError(403, 'read_only', 'This app was connected to read only. To let it save posts, revoke it in Own Your Post under Settings, API and webhooks, then connect it again and pick the choice that saves posts.')
  : refusal('read_only');

/** Checks the key and counts the call. Returns the key, or the answer to send instead. */
export async function authenticate(request: Request, deps: ApiDeps, write: boolean): Promise<ApiKey | Response> {
  if (deps.verified) return write && deps.verified.scope !== 'read_write' ? readOnly(deps.verified.app) : deps.verified;
  const raw = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  let used: { data: unknown; error: unknown };
  let app = false;
  if (raw && KEY_PATTERN.test(raw)) {
    used = await deps.rpc('api_key_use', { p_key_hash: hashKey(raw), p_write: write });
  } else if (raw && deps.verifyToken && raw.length <= 8192 && TOKEN_PATTERN.test(raw)) {
    const who = await deps.verifyToken(raw);
    if (who === 'unavailable') return apiError(500, 'server_error', 'The sign-in could not be checked. Try again.');
    if (!who) return apiError(401, 'unknown_key', 'This sign-in is not valid or has expired. Sign in to Own Your Post again.');
    app = true;
    used =await deps.rpc('api_oauth_use', { p_user_id: who.userId, p_client_id: who.clientId, p_write: write });
    if (!used.error && !used.data) return apiError(401, 'unknown_key', 'This app is not connected to a business any more. Connect it to Own Your Post again.');
  } else {
    return apiError(401, 'unknown_key', 'Send the key as Authorization: Bearer sst_...');
  }
  const { data, error } = used;
  if (error) return apiError(500, 'server_error', 'The key could not be checked. Try again.');
  if (!data || typeof data !== 'object') return apiError(401, 'unknown_key', 'This key is not valid. It may have been revoked.');
  const r = data as { error?: string; retryAfter?: number; keyId?: string; workspaceId?: string; scope?: string; keys?: unknown };
  if (r.error === 'rate_limited') {
    return apiError(429, 'rate_limited', 'Too many calls. Each key may make 120 calls a minute, 30 of them changes.', { 'retry-after': String(r.retryAfter ?? 60) });
  }
  if (r.error === 'read_only') return readOnly(app);
  if (!r.keyId || !r.workspaceId) return apiError(401, 'unknown_key', 'This key is not valid. It may have been revoked.');
  const keys = app && Array.isArray(r.keys)
    ? (r.keys as Partial<Business>[]).flatMap((b) => (typeof b?.keyId === 'string' && typeof b.workspaceId === 'string' ? [{ keyId: b.keyId, workspaceId: b.workspaceId }] : []))
    : [];
  return { keyId: r.keyId, workspaceId: r.workspaceId, scope: r.scope === 'read_write' ? 'read_write' : 'read', ...(app ? { app: true as const } : {}), ...(keys.length ? { keys } : {}) };
}

/** Every business this caller may use: one for a pasted key, each business a connected app was approved for. */
export const businesses = (key: ApiKey): Business[] => key.keys ?? [{ keyId: key.keyId, workspaceId: key.workspaceId }];

/** Each business's accounts, in the order of businesses(). */
async function accountsOf(deps: ApiDeps, key: ApiKey): Promise<(Business & { accounts: AccountRow[] })[] | Response> {
  const out: (Business & { accounts: AccountRow[] })[] = [];
  for (const b of businesses(key)) {
    const r = await call(deps, 'api_list_accounts', { p_key_id: b.keyId });
    if (r instanceof Response) return r;
    out.push({ ...b, accounts: (r.data ?? []) as AccountRow[] });
  }
  return out;
}

/**
 * The key for the business that holds accountId, so a photo is stored in the business it will be posted from: a
 * media id belongs to one business and only that business's posts can use it. With one business, accountId may be
 * left out.
 */
export async function keyForAccount(deps: ApiDeps, key: ApiKey, accountId: string): Promise<ApiKey | Response> {
  if (!accountId) {
    if (businesses(key).length === 1) return key;
    return apiError(422, 'pick_business', 'This app is connected to more than one business. Pass accountId, an account id from list_accounts, so the photo goes into that account\'s business.');
  }
  const lists = await accountsOf(deps, key);
  if (lists instanceof Response) return lists;
  const id = accountId.toLowerCase();
  const hit = lists.find((l) => l.accounts.some((a) => a.id === id));
  if (!hit) return refusal('unknown_account');
  return { keyId: hit.keyId, workspaceId: hit.workspaceId, scope: key.scope, ...(key.app ? { app: true as const } : {}) };
}

async function call(deps: ApiDeps, fn: string, args: Record<string, unknown>): Promise<{ data: unknown } | Response> {
  const { data, error } = await deps.rpc(fn, args);
  return error ? refusal(error.message) : { data };
}

// ---------- Reads ----------

export async function listAccounts(request: Request, deps: ApiDeps): Promise<Response> {
  const key = await authenticate(request, deps, false);
  if (key instanceof Response) return key;
  const lists = await accountsOf(deps, key);
  return lists instanceof Response ? lists : apiJson({ accounts: lists.flatMap((l) => l.accounts) });
}

export async function listPosts(request: Request, deps: ApiDeps): Promise<Response> {
  const key = await authenticate(request, deps, false);
  if (key instanceof Response) return key;
  const url = new URL(request.url);
  const now = (deps.now ?? (() => new Date()))().getTime();
  const read = (name: string, dflt: number): number | null => {
    const v = url.searchParams.get(name);
    if (v === null || v === '') return dflt;
    return ISO_WITH_ZONE.test(v) && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null;
  };
  const from = read('from', now - 7 * DAY_MS);
  const to = read('to', now + 30 * DAY_MS);
  if (from === null || to === null) return apiError(400, 'bad_range', 'from and to are ISO 8601 times with a zone, like 2026-12-02T09:00:00Z.');
  const posts: unknown[] = [];
  let truncated = false;
  for (const b of businesses(key)) {
    const r = await call(deps, 'api_list_posts', { p_key_id: b.keyId, p_from: new Date(from).toISOString(), p_to: new Date(to).toISOString() });
    if (r instanceof Response) return r;
    const list = (r.data ?? {}) as { truncated?: boolean; posts?: unknown[] };
    truncated ||= list.truncated === true;
    posts.push(...(list.posts ?? []));
  }
  return apiJson({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), truncated, posts });
}

export async function getPost(request: Request, deps: ApiDeps, postId: string): Promise<Response> {
  const key = await authenticate(request, deps, false);
  if (key instanceof Response) return key;
  if (!UUID.test(postId)) return refusal('unknown_post');
  for (const b of businesses(key)) {
    const r = await call(deps, 'api_get_post', { p_key_id: b.keyId, p_post_id: postId.toLowerCase() });
    if (!(r instanceof Response)) return apiJson({ post: r.data });
    if (r.status !== 404) return r;
  }
  return refusal('unknown_post');
}

// ---------- Writes ----------

interface AccountRow { id: string; business?: string; platform: string; handle: string | null; postedBy: string; captionMax?: number | null }
interface MediaRow { id: string; mime: string; width: number | null; height: number | null; bytes: number | null; durationMs: number | null }

// Words alone: a text post where the platform has one, else its own kind that needs no media (Google's local post).
// Photos: the first photo post type that takes this many, Pinterest's Pin and Google's local post included.
const WORDS_ONLY: PostType[] = ['text', 'local_post'];
const WITH_PHOTOS: PostType[] = ['feed_image', 'carousel', 'pin', 'local_post'];
function photoPostType(caps: PlatformCapabilities, count: number): PostType | null {
  if (!count) return WORDS_ONLY.find((t) => caps.postTypes.some((p) => p.type === t && p.media.min === 0)) ?? (caps.postTypes.length ? null : 'text');
  const fits = caps.postTypes.find((p) => WITH_PHOTOS.includes(p.type)
    && p.media.min <= count && count <= p.media.max && p.media.specs.some((s) => s.kind === 'image'));
  return fits?.type ?? null;
}

/** Each account's post type, and the problems a person would see in the composer. Same rules as the composer. */
export function planTargets(accounts: AccountRow[], media: MediaRow[], captionFor: (id: string) => string, scheduledAt: string | null):
  { postTypes: Map<string, PostType>; problems: string[] } {
  const postTypes = new Map<string, PostType>();
  const problems: string[] = [];
  const renditions: Rendition[] = media.map((m) => ({
    assetId: m.id, specKey: 'original', url: '', mime: m.mime, width: m.width ?? 0, height: m.height ?? 0, bytes: m.bytes ?? 0,
    ...(m.durationMs != null ? { durationMs: m.durationMs } : {}),
  }));
  const video = media.some((m) => m.mime.startsWith('video/'));
  if (video && media.length > 1) problems.push('Add one video on its own, without photos.');
  for (const a of accounts) {
    const caps = getCapabilities(a.platform as Platform);
    const name = `${a.platform} ${a.handle ?? a.id}`;
    const auto = a.postedBy === 'sentstamp';
    let postType: PostType | null;
    if (video) {
      postType = auto
        ? (a.platform === 'instagram' || a.platform === 'facebook_page' ? 'reel_short' : a.platform === 'youtube' || a.platform === 'x' || a.platform === 'linkedin' ? 'video' : a.platform === 'pinterest' ? 'pin' : null)
        : videoPostType(caps, (media[0]?.height ?? 0) > (media[0]?.width ?? 0));
    } else {
      postType = photoPostType(caps, media.length);
    }
    if (!postType) {
      problems.push(!media.length ? `${name}: needs a photo or a video.` : `${name}: can't take ${video ? 'this video' : `${media.length} photos`} in one post.`);
      continue;
    }
    postTypes.set(a.id, postType);
    const found = validateTarget(caps, {
      targetId: 'new', accountId: a.id, postType, caption: captionFor(a.id), overrides: a.captionMax ? { captionMax: a.captionMax } : {}, media: video ? renditions.slice(0, 1) : renditions, disclosure: {},
      scheduledAt: scheduledAt ?? new Date().toISOString(),
    // YouTube's consent and choices are a person's, made when approving the held post (migration 0050).
    }).filter((r) => r.severity === 'error' && (!video || auto || r.code.startsWith('caption.')) && r.code !== 'consent.missing' && r.code !== 'choice.missing');
    for (const p of found) problems.push(`${name}: ${p.message}`);
  }
  return { postTypes, problems };
}

interface CreateBody { caption?: unknown; scheduledAt?: unknown; accounts?: unknown; media?: unknown }

export async function createPost(request: Request, deps: ApiDeps): Promise<Response> {
  const key = await authenticate(request, deps, true);
  if (key instanceof Response) return key;
  const raw = await readCapped(request, MAX_JSON_BYTES);
  if (!raw) return apiError(413, 'too_large', 'The body is over 256 KB.');
  let body: CreateBody | null;
  try { body = JSON.parse(new TextDecoder().decode(raw)) as CreateBody; } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError(400, 'bad_request', 'Send a JSON body: {"caption", "scheduledAt", "accounts": [{"id"}], "media"}.');

  const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
  if (!caption) return refusal('empty_caption');
  if (caption.length > 10_000) return refusal('caption_too_long');
  let scheduledAt: string | null = null;
  if (body.scheduledAt !== undefined && body.scheduledAt !== null) {
    if (typeof body.scheduledAt !== 'string' || !ISO_WITH_ZONE.test(body.scheduledAt) || Number.isNaN(Date.parse(body.scheduledAt))) {
      return apiError(400, 'bad_time', 'scheduledAt is an ISO 8601 time with a zone, like 2026-12-02T09:00:00-05:00, or null for a draft.');
    }
    scheduledAt = new Date(Date.parse(body.scheduledAt)).toISOString();
  }
  const wanted = Array.isArray(body.accounts) ? body.accounts : [];
  if (!wanted.length) return refusal('no_accounts');
  if (wanted.length > 20) return refusal('too_many_accounts');
  const own = new Map<string, string>();
  for (const w of wanted) {
    const item = (w && typeof w === 'object' ? w : {}) as { id?: unknown; caption?: unknown };
    const id = typeof item.id === 'string' ? item.id.toLowerCase() : '';
    if (!UUID.test(id) || own.has(id)) return apiError(422, 'unknown_account', 'Each account is {"id": "<account id>"}, listed once.');
    if (item.caption !== undefined && (typeof item.caption !== 'string' || item.caption.length > 10_000)) return refusal('bad_caption');
    own.set(id, typeof item.caption === 'string' ? item.caption.trim() : '');
  }
  if (body.media !== undefined && !Array.isArray(body.media)) return apiError(400, 'bad_request', 'media is a list of media ids.');
  const rawMedia: unknown[] = Array.isArray(body.media) ? body.media : [];
  if (rawMedia.length > 10) return refusal('too_many_photos');
  if (rawMedia.some((m) => typeof m !== 'string' || !UUID.test(m))) return refusal('unknown_photo');
  const mediaIds = (rawMedia as string[]).map((m) => m.toLowerCase());
  if (new Set(mediaIds).size !== mediaIds.length) return refusal('unknown_photo');

  // The business is the one that holds the accounts. A post goes to one business, so accounts from two are refused.
  const lists = await accountsOf(deps, key);
  if (lists instanceof Response) return lists;
  const holders = [...own.keys()].map((id) => lists.find((l) => l.accounts.some((a) => a.id === id)));
  if (holders.some((h) => !h)) return refusal('unknown_account');
  const used = [...new Set(holders)] as (typeof lists)[number][];
  if (used.length > 1) {
    const names = used.map((l) => l.accounts[0]?.business ?? 'a business').join(' and ');
    return apiError(422, 'mixed_businesses', `Those accounts belong to different businesses (${names}). Save one post per business.`);
  }
  const biz = used[0]!;
  const accounts = [...own.keys()].map((id) => biz.accounts.find((a) => a.id === id)!);
  const mediaRes = mediaIds.length ? await call(deps, 'api_media_info', { p_key_id: biz.keyId, p_ids: mediaIds }) : { data: [] };
  if (mediaRes instanceof Response) return mediaRes;
  const byId = new Map(((mediaRes.data ?? []) as MediaRow[]).map((m) => [m.id, m]));
  if (byId.size !== mediaIds.length) return refusal('unknown_photo');
  if (mediaIds.some((id) => !byId.has(id))) return refusal('unknown_photo');
  const media = mediaIds.map((id) => byId.get(id)!);

  const captionFor = (id: string) => own.get(id) || caption;
  // Checked as each platform gets it: tagged people (@[Name]) become their handles there, which can change the length.
  const peopleRes = /@\[/.test([caption, ...own.values()].join('\n')) ? await call(deps, 'api_people', { p_key_id: biz.keyId }) : { data: [] };
  if (peopleRes instanceof Response) return peopleRes;
  const people = (Array.isArray(peopleRes.data) ? peopleRes.data : []) as TaggedPerson[];
  const platformOf = new Map(accounts.map((a) => [a.id, a.platform]));
  const sentFor = (id: string) => resolveTags(captionFor(id), platformOf.get(id) ?? '', handlesFor(people, platformOf.get(id) ?? ''));
  const { postTypes, problems } = planTargets(accounts, media, sentFor, scheduledAt);
  if (problems.length) return Response.json({ error: { code: 'invalid_post', message: problems[0], problems } }, { status: 422, headers: HEADERS });

  const targets = accounts.map((a) => ({
    accountId: a.id, postType: postTypes.get(a.id), ...(own.get(a.id) && own.get(a.id) !== caption ? { caption: own.get(a.id) } : {}),
  }));
  const created = await call(deps, 'api_create_post', {
    p_key_id: biz.keyId, p_caption: caption, p_scheduled_at: scheduledAt, p_targets: targets, p_media: mediaIds,
  });
  if (created instanceof Response) return created;
  if (typeof created.data !== 'string') return refusal(undefined);
  const post = await call(deps, 'api_get_post', { p_key_id: biz.keyId, p_post_id: created.data });
  // Said, not refused: a link can belong at the end of a long article on X.
  const warnings = accounts.flatMap((a) => {
    const links = leavesLinksOut(a.platform) ? linksOf(captionFor(a.id)) : [];
    return links.length ? [`${a.platform} ${a.handle ?? a.id}: its words have a link (${links.join(', ')}). X charges $0.20 to post a link through Own Your Post instead of $0.015. The post is saved as it is. Unless this is a long article with the link at the very end, cancel it and save it again with this account's own caption, worded without the link (a music credit keeps its links: its license asks for them).`] : [];
  });
  return apiJson({ post: post instanceof Response ? { id: created.data } : post.data, ...(warnings.length ? { warnings } : {}) }, 201);
}

export async function cancelPost(request: Request, deps: ApiDeps, postId: string): Promise<Response> {
  const key = await authenticate(request, deps, true);
  if (key instanceof Response) return key;
  if (!UUID.test(postId)) return refusal('unknown_post');
  const id = postId.toLowerCase();
  // A post id is in at most one business; each other business answers that it has no such post.
  for (const b of businesses(key)) {
    const r = await call(deps, 'api_cancel_post', { p_key_id: b.keyId, p_post_id: id });
    if (r instanceof Response) {
      if (r.status === 404) continue;
      return r;
    }
    const post = await call(deps, 'api_get_post', { p_key_id: b.keyId, p_post_id: id });
    return apiJson({ cancelled: r.data, post: post instanceof Response ? { id: postId } : post.data });
  }
  return refusal('unknown_post');
}

/** Reads at most max bytes of the body; null when it is longer. */
export async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

// What api_add_media raises, word for word. Only these mean its transaction rolled back.
/** C0 control characters, DEL and C1 control characters, apart from tab, line feed and carriage return. */
function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

// Postgres error classes that mean the statement itself was refused, so its transaction rolled back: data
// exceptions (22), integrity violations (23), a transaction rolled back as a serialization failure or deadlock
// (40001, 40P01), syntax or access problems (42) and raised exceptions (P0).
// Connection, timeout and server-side errors are left out: the work may have committed before the answer was
// lost, so they go through the retry instead.
const REFUSED_BY_DATABASE = /^(?:(?:22|23|42|P0)[0-9A-Z]{3}|40001|40P01)$/;

const DUPLICATE_MEDIA = /duplicate key value violates unique constraint "media_assets_pkey"/;
const ADD_MEDIA_REFUSALS = new Set(['unknown_key', 'read_only', 'photo_type', 'photo_too_big', 'photo_shape', 'alt_too_long', 'bad_checksum', 'bad_storage_key']);

export async function uploadMedia(request: Request, deps: ApiDeps): Promise<Response> {
  const key = await authenticate(request, deps, true);
  if (key instanceof Response) return key;
  if (!deps.store) return apiError(500, 'server_error', 'Uploads are not set up here.');
  const alt = new URL(request.url).searchParams.get('alt') ?? '';
  if (alt.length > 1000) return refusal('alt_too_long');
  if (hasControlCharacter(alt)) return refusal('alt_bad_characters');   // Postgres cannot store a NUL
  const bytes = await readCapped(request, MAX_UPLOAD_BYTES);
  if (!bytes) return refusal('photo_too_big');
  if (!bytes.length) return apiError(400, 'bad_request', 'Send the photo itself as the body, with Content-Type image/jpeg or image/png.');
  const info = imageInfo(bytes);
  if (!info) return refusal('photo_type');

  const assetId = randomUUID();
  const storageKey = `ws/${key.workspaceId}/originals/${assetId}/api.${info.mime === 'image/png' ? 'png' : 'jpg'}`;
  try {
    await deps.store.put(storageKey, bytes, { contentType: info.mime });
  } catch {
    // Nothing points at this file yet, so it is always safe to take away whatever part of it was written.
    await deps.store.delete(storageKey).catch(() => undefined);
    return apiError(502, 'storage_failed', 'The photo could not be stored, or Own Your Post could not confirm it was. No media id was made. Try again.');
  }
  const made = apiJson({ media: { id: assetId, mime: info.mime, width: info.width, height: info.height, bytes: bytes.length, altText: alt.trim() || null } }, 201);
  const register = () => deps.rpc('api_add_media', {
    p_key_id: key.keyId, p_asset_id: assetId, p_storage_key: storageKey, p_mime: info.mime, p_bytes: bytes.length,
    p_width: info.width, p_height: info.height, p_checksum: createHash('sha256').update(bytes).digest('hex'), p_alt: alt,
  });
  let { error } = await register();
  // A refusal to the first try (one of ours, or a Postgres error of a class that means the statement itself was
  // refused) proves nothing was saved. Only the first try counts: by a second try the key may have been revoked,
  // and that refusal says nothing about whether the first try's row exists.
  const refusedFirst = !!error && (ADD_MEDIA_REFUSALS.has(error.message) || REFUSED_BY_DATABASE.test(error.code ?? ''));
  if (error && !refusedFirst) {
    // A lost answer: the first try may have saved the row, may still be saving it, or never arrived. Trying
    // again with the same id settles it, because the database makes the second try wait for the first: a
    // duplicate id means the first saved it, success means this one did.
    ({ error } = await register());
    if (error && DUPLICATE_MEDIA.test(error.message)) error = null;
  }
  if (!error) return made;
  // A refusal to the first try saved nothing, so the file goes. After any other failure the file stays:
  // an unused file costs little, a photo row without its file breaks a post.
  if (refusedFirst) await deps.store.delete(storageKey).catch(() => undefined);
  return refusal(error.message);
}
