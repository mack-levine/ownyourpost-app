// The posting MCP server at /mcp: lets an agent (Claude, ChatGPT, Cursor, n8n and the like) read a business's
// accounts and posts and save posts, with the same key, limits and rules as the public API (docs/api.md).
// Every tool is a call to the public API's own handler, so nothing here can do more than the API can:
// a post with a time waits for a person to approve it, and a post with no time is a draft.
import { addVideoFromUrl, finishUpload, startUpload, type UploadDeps } from './api-upload';
import { apiError, authenticate, cancelPost, createPost, getPost, keyForAccount, listAccounts, listPosts, readCapped, uploadMedia, type ApiDeps } from './api-v1';

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
}

const obj = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: false });
const postId = { type: 'string', description: 'The post id that create_post or list_posts returned.' };
const READ = { readOnlyHint: true, openWorldHint: false } as const;

export const POSTS_TOOLS: readonly Tool[] = [
  {
    name: 'list_accounts',
    title: 'List connected accounts',
    description: 'List the social media accounts in Own Your Post, across every business this connection covers: id, the business\'s name, platform, handle, and whether Own Your Post posts to it or the owner posts it by hand. Pick accounts by the business the person named, and use the ids in create_post.',
    inputSchema: obj({}),
    annotations: READ,
  },
  {
    name: 'list_posts',
    title: 'List posts',
    description: 'List posts between two times, from every business this connection covers, for a calendar view or to see what went out. Defaults to the last 7 days through the next 30. Each post has its status and, once live, a link per account.',
    inputSchema: obj({
      from: { type: 'string', description: 'ISO 8601 time with a zone, like 2026-12-01T00:00:00-05:00.' },
      to: { type: 'string', description: 'ISO 8601 time with a zone.' },
    }),
    annotations: READ,
  },
  {
    name: 'get_post',
    title: 'Get one post',
    description: 'Read one post: caption, time, media, and per account its status, the live link once published, and any problem.',
    inputSchema: obj({ postId }, ['postId']),
    annotations: READ,
  },
  {
    name: 'create_post',
    title: 'Save a post for approval',
    description: 'Save a post to one or more accounts of one business. Accounts from two businesses are refused: save one post per business. With no scheduledAt it is a draft. With a time it waits for the owner to approve it in Own Your Post. Nothing is published until a person approves it. The caption is checked against each platform\'s rules, and any problems come back listed so you can fix them. For an X account, leave web addresses out: give it its own caption, reworded so it reads well without the link (a bare name like example.com counts as a link). Only a long article may end with one. A link on X comes back in warnings.',
    inputSchema: obj({
      caption: { type: 'string', description: 'The words of the post, up to 10,000 characters. To tag someone on the business\'s People list, write @[Their name]: each platform gets their handle there, or their plain name.' },
      accounts: {
        type: 'array', minItems: 1, maxItems: 20, description: 'Accounts from list_accounts.',
        items: obj({ id: { type: 'string' }, caption: { type: 'string', description: 'Different words for this account only. Optional.' } }, ['id']),
      },
      scheduledAt: { type: ['string', 'null'], description: 'ISO 8601 time with a zone, like 2026-12-08T09:00:00-05:00, or null for a draft.' },
      media: { type: 'array', maxItems: 10, items: { type: 'string' }, description: 'Media ids from finish_upload, add_photo_from_url or the API\'s POST /media, added to the same business as the accounts. One video on its own, or up to 10 photos. Optional.' },
    }, ['caption', 'accounts']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'cancel_post',
    title: 'Cancel a post',
    description: 'Cancel what is still waiting on a post: a draft, an approval, a scheduled time or a reminder. Anything already published stays up.',
    inputSchema: obj({ postId }, ['postId']),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'add_photo_from_url',
    title: 'Add a photo from a web address',
    description: 'Copy one JPEG or PNG, up to 4 MB, from a public https address into a business\'s photo library and get back its media id for create_post. The photo goes into the business of accountId, and only that business\'s posts can use it. The address must open the photo itself, with no redirect, not a page that shows it.',
    inputSchema: obj({
      url: { type: 'string', description: 'A public https address of a JPEG or PNG.' },
      accountId: { type: 'string', description: 'An account id from list_accounts that the photo will be posted to. Needed when this connection covers more than one business.' },
      altText: { type: 'string', description: 'What the photo shows, for people who cannot see it. Optional, up to 1,000 characters.' },
    }, ['url']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'add_video_from_url',
    title: 'Add a video from a web address',
    description: 'Copy one MP4 or MOV video, up to 50 MB, from a public https address into a business\'s media library and get back its media id for create_post. The address must open the video file itself, with no redirect. For a file on disk, use start_upload instead. Pass width, height and durationMs if you know them, so each platform\'s rules can be checked before the post goes out.',
    inputSchema: obj({
      url: { type: 'string', description: 'A public https address of an MP4 or MOV file.' },
      accountId: { type: 'string', description: 'An account id from list_accounts that the video will be posted to. Needed when this connection covers more than one business.' },
      altText: { type: 'string', description: 'What the video shows, for people who cannot see it. Optional, up to 1,000 characters.' },
      width: { type: 'integer', minimum: 1, maximum: 20000, description: 'Width in pixels. Optional.' },
      height: { type: 'integer', minimum: 1, maximum: 20000, description: 'Height in pixels. Optional.' },
      durationMs: { type: 'integer', minimum: 1, maximum: 86400000, description: 'Length in milliseconds. Optional.' },
    }, ['url']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'start_upload',
    title: 'Start uploading a photo or video file',
    description: 'Upload a file you have on disk, such as a video, into a business\'s media library. Step 1 of 3: give the file\'s name, type and exact size in bytes; you get back a one-time upload url and a ticket. Step 2: PUT the file\'s bytes to the url with the given content-type header (for example curl -X PUT -H "content-type: video/mp4" --data-binary @reel.mp4 "<url>"). Step 3: call finish_upload with the ticket to get the media id for create_post. Takes MP4 or MOV videos up to 50 MB, and JPEG or PNG photos up to 4,000,000 bytes. The file goes into the business of accountId.',
    inputSchema: obj({
      filename: { type: 'string', description: 'The file\'s name with its extension, like reel.mp4.' },
      mime: { type: 'string', enum: ['video/mp4', 'video/quicktime', 'image/jpeg', 'image/png'], description: 'The file\'s type.' },
      bytes: { type: 'integer', minimum: 1, description: 'The file\'s exact size in bytes.' },
      accountId: { type: 'string', description: 'An account id from list_accounts that the file will be posted to. Needed when this connection covers more than one business.' },
    }, ['filename', 'mime', 'bytes']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'finish_upload',
    title: 'Finish uploading a file',
    description: 'Step 3 of an upload: after the file\'s bytes were PUT to start_upload\'s url, check the file and add it to the business\'s media library. Returns the media id for create_post. For a video, pass its width, height and durationMs if you know them (for example from ffprobe), so each platform\'s rules can be checked before the post goes out.',
    inputSchema: obj({
      ticket: { type: 'string', description: 'The ticket start_upload returned.' },
      altText: { type: 'string', description: 'What the photo or video shows, for people who cannot see it. Optional, up to 1,000 characters.' },
      width: { type: 'integer', minimum: 1, maximum: 20000, description: 'A video\'s width in pixels. Optional.' },
      height: { type: 'integer', minimum: 1, maximum: 20000, description: 'A video\'s height in pixels. Optional.' },
      durationMs: { type: 'integer', minimum: 1, maximum: 86400000, description: 'A video\'s length in milliseconds. Optional.' },
    }, ['ticket']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];


// The revisions this server answers in: plain JSON over POST, no batches, no server-sent stream, which both allow.
// The first is offered to a client that asks for another; Claude's connector check sends 2025-11-25.
const PROTOCOLS = ['2025-06-18', '2025-11-25'];
const MAX_MESSAGE_BYTES = 300 * 1024;
const HEADERS = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
const WRITE_TOOLS = new Set(['create_post', 'cancel_post', 'add_photo_from_url', 'add_video_from_url', 'start_upload', 'finish_upload']);

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const rpcError = (id: unknown, message: string, code = -32000) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(body, { status, headers: { ...HEADERS, ...extra } });

/** Where an app finds out how to sign a person in (RFC 9728), named on every 401 as MCP's authorization rules ask. */
export const resourceMetadataUrl = (requestUrl: string) => new URL('/.well-known/oauth-protected-resource/mcp', requestUrl).toString();

/** The API's answer as an MCP answer. A refused key, the rate limit or a server fault stays an HTTP error; anything else is the tool's result. */
async function fromApi(id: unknown, res: Response, requestUrl: string): Promise<Response> {
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  if (res.status === 401 || res.status === 429 || res.status >= 500) {
    const retry = res.headers.get('retry-after');
    const extra: Record<string, string> = retry ? { 'retry-after': retry } : {};
    if (res.status === 401) extra['www-authenticate'] = `Bearer resource_metadata="${resourceMetadataUrl(requestUrl)}"`;
    return reply(rpcError(id, body?.error?.message ?? 'The key could not be checked.'), res.status, extra);
  }
  const failed = res.status >= 400;
  const payload = body ?? (failed ? { error: { message: 'The call failed. Try again.' } } : {});
  return reply(rpcResult(id, {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: failed,
  }));
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A refusal shaped like the API's, for arguments that do not match a tool's schema. */
const badArgs = (message: string) => Response.json({ error: { code: 'bad_arguments', message } }, { status: 400 });

/** Arguments the tool's schema does not allow are refused, so a misspelled field never turns into a silent default. */
function checkArgs(tool: Tool, args: Record<string, unknown>): Response | null {
  const allowed = Object.keys((tool.inputSchema.properties ?? {}) as Record<string, unknown>);
  const extra = Object.keys(args).find((k) => !allowed.includes(k));
  if (extra) return badArgs(`${tool.name} has no argument named ${extra}. It takes: ${allowed.join(', ') || 'nothing'}.`);
  for (const field of ['from', 'to', 'postId', 'caption', 'url', 'altText', 'accountId', 'filename', 'mime', 'ticket'] as const) {
    if (args[field] !== undefined && typeof args[field] !== 'string') return badArgs(`${field} must be text.`);
  }
  if ((tool.name === 'get_post' || tool.name === 'cancel_post') && !str(args.postId)) return badArgs('postId is required.');
  if ((tool.name === 'add_photo_from_url' || tool.name === 'add_video_from_url') && !/^https:\/\//i.test(str(args.url))) return badArgs('url must be an https address.');
  if (str(args.altText).length > 1000) return badArgs('altText is over 1,000 characters.');
  if (tool.name === 'start_upload' && (!str(args.filename) || str(args.filename).length > 255)) return badArgs('filename is the file\'s name, 1 to 255 characters.');
  if (tool.name === 'start_upload' && !str(args.mime)) return badArgs('mime is required.');
  if (tool.name === 'finish_upload' && (!str(args.ticket) || str(args.ticket).length > 4096)) return badArgs('ticket is the ticket start_upload returned.');
  for (const field of ['bytes', 'width', 'height', 'durationMs'] as const) {
    if (args[field] !== undefined && !(typeof args[field] === 'number' && Number.isInteger(args[field]))) return badArgs(`${field} must be a whole number.`);
  }
  if (tool.name === 'create_post' && Array.isArray(args.accounts)) {
    const odd = args.accounts.find((a) => !isObject(a) || Object.keys(a).some((k) => k !== 'id' && k !== 'caption'));
    if (odd !== undefined) return badArgs('Each account is {"id": "...", "caption": "optional"}.');
  }
  return null;
}

/** Runs one tool by calling the public API's handler. The key was already checked and counted, so the handler does not count it again. */
async function callTool(request: Request, deps: ApiDeps, name: string, args: Record<string, unknown>, uploads?: UploadDeps): Promise<Response> {
  const api = (path: string, init: RequestInit = {}) => new Request(new URL(`/api/v1${path}`, request.url), {
    ...init, headers: { ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });
  switch (name) {
    case 'list_accounts':
      return listAccounts(api('/accounts'), deps);
    case 'list_posts': {
      const q = new URLSearchParams();
      if (str(args.from)) q.set('from', str(args.from));
      if (str(args.to)) q.set('to', str(args.to));
      return listPosts(api(`/posts${q.size ? `?${q}` : ''}`), deps);
    }
    case 'get_post':
      return getPost(api('/posts/x'), deps, str(args.postId));
    case 'create_post': {
      const body = { caption: args.caption, accounts: args.accounts, scheduledAt: args.scheduledAt ?? null, ...(args.media !== undefined ? { media: args.media } : {}) };
      return createPost(api('/posts', { method: 'POST', body: JSON.stringify(body) }), deps);
    }
    case 'cancel_post':
      return cancelPost(api('/posts/x/cancel', { method: 'POST' }), deps, str(args.postId));
    case 'add_photo_from_url': {
      if (!deps.fetchImage || !deps.store) return apiError(500, 'server_error', 'Adding photos from a web address is not set up here.');
      const into = deps.verified ? await keyForAccount(deps, deps.verified, str(args.accountId)) : null;
      if (into instanceof Response) return into;
      const alt = str(args.altText);
      const got = await deps.fetchImage(str(args.url));
      if (!got) {
        return apiError(422, 'photo_not_fetched', 'That address did not give back a JPEG or PNG under 4 MB. Use a public https link that opens the photo itself, with no redirect.');
      }
      return uploadMedia(new Request(new URL(`/api/v1/media${alt ? `?${new URLSearchParams({ alt })}` : ''}`, request.url), { method: 'POST', body: got.bytes as BodyInit }), into ? { ...deps, verified: into } : deps);
    }
    case 'add_video_from_url':
    case 'start_upload':
    case 'finish_upload': {
      if (!uploads || !deps.verified) return apiError(500, 'server_error', 'Uploads are not set up here.');
      if (name === 'add_video_from_url') {
        return addVideoFromUrl(deps, deps.verified, uploads, { url: str(args.url), accountId: str(args.accountId), altText: str(args.altText), width: args.width, height: args.height, durationMs: args.durationMs });
      }
      return name === 'start_upload'
        ? startUpload(deps, deps.verified, uploads, { filename: str(args.filename), mime: str(args.mime), bytes: args.bytes, accountId: str(args.accountId) })
        : finishUpload(deps, deps.verified, uploads, { ticket: str(args.ticket), altText: str(args.altText), width: args.width, height: args.height, durationMs: args.durationMs });
    }
    default:
      return badArgs(`There is no tool named ${name}.`);
  }
}

/** One JSON-RPC message over HTTP POST (MCP's Streamable HTTP transport, plain JSON answers). */
export async function handlePostsMcp(request: Request, deps: ApiDeps, uploads?: UploadDeps): Promise<Response> {
  // A web page must not be able to drive this from someone's browser. Agents and servers send no Origin.
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== new URL(request.url).origin) return reply(rpcError(null, 'This origin may not call the server.', -32600), 403);
  // No sign-in at all: say where to sign in before judging the message, as MCP clients probe with whatever they send first.
  if (!request.headers.get('authorization')) {
    let id: unknown = null;
    try {
      const peek = await readCapped(request, MAX_MESSAGE_BYTES);
      id = (JSON.parse(new TextDecoder().decode(peek ?? new Uint8Array())) as { id?: unknown }).id ?? null;
    } catch { /* unreadable or not JSON: no id to echo */ }
    if (typeof id !== 'string' && !Number.isInteger(id)) id = null;
    return reply(rpcError(id, 'Sign in first: send Authorization: Bearer with a key or an Own Your Post sign-in.'), 401,
      { 'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl(request.url)}"` });
  }
  const version = request.headers.get('mcp-protocol-version');
  if (version !== null && !PROTOCOLS.includes(version)) return reply(rpcError(null, `Protocol version ${version || '(empty)'} is not supported. Use ${PROTOCOLS.join(' or ')}.`, -32600), 400);

  // The body is read before the key is checked only to know whether the call writes. Every answer before the
  // key check is about the message's shape, never about tools, posts or accounts.
  const raw = await readCapped(request, MAX_MESSAGE_BYTES);
  if (!raw) return reply(rpcError(null, 'The message is over 300 KB.', -32600), 413);
  let message: unknown;
  try { message = JSON.parse(new TextDecoder().decode(raw)); } catch { return reply(rpcError(null, 'The body is not valid JSON.', -32700), 400); }
  if (Array.isArray(message)) return reply(rpcError(null, 'Send one message at a time.', -32600), 400);
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return reply(rpcError(null, 'Expected a JSON-RPC 2.0 message.', -32600), 400);
  }
  const method = message.method;
  const hasId = 'id' in message;
  const id = message.id;
  if (hasId && typeof id !== 'string' && !Number.isInteger(id)) return reply(rpcError(null, 'A request id is text or a whole number.', -32600), 400);
  if (message.params !== undefined && !isObject(message.params)) return reply(rpcError(hasId ? id : null, 'params must be an object.', -32602), 400);
  const params = (message.params ?? {}) as Record<string, unknown>;
  const toolName = method === 'tools/call' ? str(params.name) : '';

  // Every message needs a working key, so a stranger learns nothing, not even the tool names.
  // If the key cannot be checked (the database is down), nothing goes through. A write tool is counted as a write.
  const key = await authenticate(request, deps, WRITE_TOOLS.has(toolName));
  if (key instanceof Response) return fromApi(hasId ? id : null, key, request.url);
  const checked: ApiDeps = { ...deps, verified: key };

  // A notification has no id and gets no answer.
  if (!hasId) return new Response(null, { status: 202, headers: HEADERS });

  if (method === 'initialize') {
    const asked = str(params.protocolVersion);
    return reply(rpcResult(id, {
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'own-your-post', title: 'Own Your Post', version: '1.0.0' },
      instructions: 'Own Your Post schedules social media posts for small businesses. Call list_accounts first: one connection can cover several businesses, and each account names its business. A post goes to one business. To add a video or photo file from disk, use start_upload, PUT the file, then finish_upload. Posts you save wait for the owner to approve them; nothing is published without a person.',
    }));
  }
  if (method === 'ping') return reply(rpcResult(id, {}));
  if (method === 'tools/list') return reply(rpcResult(id, { tools: POSTS_TOOLS }));
  if (method === 'tools/call') {
    const tool = POSTS_TOOLS.find((t) => t.name === toolName);
    if (!tool) return reply(rpcError(id, `There is no tool named ${toolName}.`, -32602));
    if (params.arguments !== undefined && !isObject(params.arguments)) return fromApi(id, badArgs('arguments must be an object.'), request.url);
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const refused = checkArgs(tool, args);
    return fromApi(id, refused ?? await callTool(request, checked, toolName, args, uploads), request.url);
  }
  return reply(rpcError(id, `Unsupported method ${method}`, -32601));
}