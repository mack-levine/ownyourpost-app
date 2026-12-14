// Bluesky connector. Platform notes: docs/platforms/bluesky.md (checked 2026-10-30).
// Posting writes an app.bsky.feed.post record to the account's own repo. The record key is derived from the
// idempotency key, so Bluesky itself refuses a second copy of the same attempt.
import { bluesky as BLUESKY_CAPS } from '../capabilities/bluesky';
import { captionHash, lfOnly } from '../hash';
import type {
  AccountCredentials, ConnectedAccount, Connector, FindExistingQuery, MetricValue, PlatformCapabilities, PlatformError,
  PublishResult, Rendition, StatusResult, TargetInput, ValidationResult,
} from '../types';
import { replyRef, validateTarget } from '../validate';
import { classifyBlueskyError, type Phase } from './errors';
import { detectFacets } from './facets';
import type { BlueskySession, SessionProvider } from './session';
import { tidForAttempt } from './tid';
import { PUBLIC_APPVIEW, REQUEST_TIMEOUT_MS, xrpc, XrpcError, type Fetch } from './xrpc';

export const POST_COLLECTION = 'app.bsky.feed.post';

interface BlobRef { $type: 'blob'; ref: { $link: string }; mimeType: string; size: number }
interface StrongRef { uri: string; cid: string }
interface RecordOut { uri: string; cid?: string; value: { text?: string; createdAt?: string } }

export interface BlueskyConnectorOptions {
  sessions: SessionProvider;
  /** Unauthenticated fetch for the public AppView and for media URLs. */
  fetch?: Fetch;
  now?: () => number;
}

/** at://did/app.bsky.feed.post/rkey -> parts. */
export function parsePostUri(uri: string): { did: string; rkey: string } | null {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri);
  return m ? { did: m[1]!, rkey: m[2]! } : null;
}

export const permalinkFor = (did: string, rkey: string) => `https://bsky.app/profile/${did}/post/${rkey}`;

export class BlueskyConnector implements Connector {
  private readonly http: Fetch;
  private readonly now: () => number;

  constructor(private readonly opts: BlueskyConnectorOptions) {
    this.http = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  capabilities(): PlatformCapabilities { return BLUESKY_CAPS; }

  // ----- connect -----
  // Bluesky asks multi-user apps to sign people in with OAuth. That needs the app's public HTTPS address
  // (client metadata and keys are served from it), so it is built once the domain exists.

  async connectUrl(): Promise<string> {
    throw new Error('Bluesky sign-in needs the app to be live at its own address first.');
  }

  async handleCallback(): Promise<{ accounts: ConnectedAccount[] }> {
    throw new Error('Bluesky sign-in needs the app to be live at its own address first.');
  }

  /** Sessions refresh themselves on first use after expiry. */
  async refresh(): Promise<{ expiresAt?: string }> { return {}; }

  /** App passwords are revoked by the owner in Bluesky's settings; OAuth revocation comes with OAuth sign-in. */
  async revoke(): Promise<void> {}

  validate(target: TargetInput): ValidationResult[] { return validateTarget(BLUESKY_CAPS, target); }

  async prepareMedia(): Promise<Rendition> {
    throw new Error('Bluesky renditions come from the media pipeline.');
  }

  /** Bluesky reports no post quota; the per-account write-point buckets in capabilities cover it. */
  async readQuota() { return []; }

  // ----- publish -----

  async publish(creds: AccountCredentials, target: TargetInput, idempotencyKey: string): Promise<PublishResult> {
    let phase: Phase = 'prepare';
    try {
      const s = await this.opts.sessions(creds.accountId);
      // Facet positions are byte offsets into the text as posted, so the line endings are settled first.
      const text = lfOnly(target.caption);
      const facets = await detectFacets(text, (h) => this.resolveHandle(h));
      const embed = await this.buildEmbed(s, target);
      const rkey = tidForAttempt(idempotencyKey, Date.parse(target.scheduledAt));
      const langs = Array.isArray(target.overrides.langs) ? (target.overrides.langs as string[]).slice(0, 3) : undefined;
      // A later part of a thread: a reply needs strong references (uri and cid) to the first part and the one before.
      const replyTo = replyRef(target.overrides.replyTo);
      const reply = replyTo ? { root: await this.strongRef(s, replyTo.rootId), parent: await this.strongRef(s, replyTo.id) } : undefined;
      const record: Record<string, unknown> = {
        $type: POST_COLLECTION,
        text,
        createdAt: new Date(this.now()).toISOString(),
        ...(reply ? { reply } : {}),
        ...(facets.length ? { facets } : {}),
        ...(embed ? { embed } : {}),
        ...(langs?.length ? { langs } : {}),
      };
      phase = 'create';
      try {
        const out = await xrpc<StrongRef>(this.pds(s), 'com.atproto.repo.createRecord', {
          json: { repo: s.did, collection: POST_COLLECTION, rkey, record },
        });
        return { ok: true, platformPostId: out.uri, permalink: permalinkFor(s.did, rkey), state: 'published' };
      } catch (e) {
        // Same attempt, already written (our earlier call got through): that is our post, not a duplicate.
        if (e instanceof XrpcError && e.status === 400 && /exist/i.test(e.message)) {
          phase = 'read';
          const existing = await this.getRecord(s, s.did, rkey);
          if (existing) return { ok: true, platformPostId: existing.uri, permalink: permalinkFor(s.did, rkey), state: 'published' };
        }
        throw e;
      }
    } catch (e) {
      return { ok: false, error: classifyBlueskyError(e, phase, this.now()) };
    }
  }

  private async buildEmbed(s: BlueskySession, t: TargetInput): Promise<Record<string, unknown> | undefined> {
    if (!t.media.length) return undefined;
    const alts = altTexts(t.overrides.altText, t.media.length);
    if (t.media.length === 1 && t.media[0]!.mime.startsWith('video/')) {
      const m = t.media[0]!;
      const blob = await this.uploadBlob(s, m);
      return { $type: 'app.bsky.embed.video', video: blob, aspectRatio: { width: m.width, height: m.height }, ...(alts[0] ? { alt: alts[0] } : {}) };
    }
    const images = [];
    for (const [i, m] of t.media.entries()) {
      const blob = await this.uploadBlob(s, m);
      images.push({ image: blob, alt: alts[i] ?? '', aspectRatio: { width: m.width, height: m.height } });
    }
    return { $type: 'app.bsky.embed.images', images };
  }

  private async uploadBlob(s: BlueskySession, m: Rendition): Promise<BlobRef> {
    const res = await this.http(m.url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`could not read rendition ${m.specKey}: HTTP ${res.status}`);
    const data = new Uint8Array(await res.arrayBuffer());
    const out = await xrpc<{ blob: BlobRef }>(this.pds(s), 'com.atproto.repo.uploadBlob', { bytes: { data, mime: m.mime } });
    return out.blob;
  }

  // ----- after publishing -----

  async getStatus(creds: AccountCredentials, platformPostId: string): Promise<StatusResult> {
    const p = parsePostUri(platformPostId);
    if (!p) return { state: 'not_found' };
    try {
      const s = await this.opts.sessions(creds.accountId);
      const r = await this.getRecord(s, p.did, p.rkey);
      return r ? { state: 'published', permalink: permalinkFor(p.did, p.rkey) } : { state: 'not_found' };
    } catch (e) {
      return { state: 'processing', error: classifyBlueskyError(e, 'read', this.now()) };
    }
  }

  async readBack(creds: AccountCredentials, platformPostId: string): Promise<{ permalink?: string } | null> {
    const st = await this.getStatus(creds, platformPostId);
    return st.state === 'published' ? { permalink: st.permalink } : null;
  }

  /** Newest records of the account, matched by caption hash and createdAt. Reads at most 300 records. */
  async findExisting(creds: AccountCredentials, q: FindExistingQuery): Promise<{ platformPostId: string; permalink?: string } | null> {
    const s = await this.opts.sessions(creds.accountId);
    const from = Date.parse(q.windowStart);
    const to = Date.parse(q.windowEnd);
    let cursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const out = await xrpc<{ records: RecordOut[]; cursor?: string }>(this.pds(s), 'com.atproto.repo.listRecords', {
        params: { repo: s.did, collection: POST_COLLECTION, limit: 100, cursor },
      });
      for (const r of out.records) {
        const at = Date.parse(r.value.createdAt ?? '');
        if (typeof r.value.text === 'string' && captionHash(r.value.text) === q.captionHash && at >= from && at <= to) {
          const p = parsePostUri(r.uri);
          return { platformPostId: r.uri, ...(p ? { permalink: permalinkFor(p.did, p.rkey) } : {}) };
        }
      }
      if (!out.cursor || !out.records.length) break;
      cursor = out.cursor;
    }
    return null;
  }

  // ----- metrics (public counts from the AppView; Bluesky has no analytics API) -----

  async fetchPostMetrics(_creds: AccountCredentials, platformPostIds: string[]): Promise<Record<string, MetricValue[]>> {
    const out: Record<string, MetricValue[]> = {};
    const uris = platformPostIds.filter((u) => parsePostUri(u));
    const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
    for (let i = 0; i < uris.length; i += 25) {
      const res = await xrpc<{ posts?: { uri: string; likeCount?: number; repostCount?: number; replyCount?: number; quoteCount?: number; bookmarkCount?: number }[] }>(
        { serviceUrl: PUBLIC_APPVIEW, fetch: this.http }, 'app.bsky.feed.getPosts', { params: { uris: uris.slice(i, i + 25) }, timeoutMs: 15_000 });
      for (const p of res.posts ?? []) {
        const reposts = n(p.repostCount);
        const quotes = n(p.quoteCount);
        out[p.uri] = [
          { metric: 'likes', value: n(p.likeCount), sourceField: 'likeCount' },
          { metric: 'comments', value: n(p.replyCount), sourceField: 'replyCount' },
          // Both parts or nothing: one missing part would make the sum too small.
          { metric: 'shares', value: reposts === null || quotes === null ? null : reposts + quotes, sourceField: 'repostCount+quoteCount' },
          { metric: 'saves', value: n(p.bookmarkCount), sourceField: 'bookmarkCount' },
        ];
      }
    }
    return out;
  }

  async fetchAccountMetrics(creds: AccountCredentials): Promise<Record<string, MetricValue[]>> {
    const s = await this.opts.sessions(creds.accountId);
    const p = await xrpc<{ followersCount?: number }>({ serviceUrl: PUBLIC_APPVIEW, fetch: this.http }, 'app.bsky.actor.getProfile', { params: { actor: s.did } });
    return { [creds.accountId]: [{ metric: 'followers', value: p.followersCount ?? null, sourceField: 'followersCount' }] };
  }

  /** Human-approved only; the engine and app enforce that before calling. */
  async deletePost(creds: AccountCredentials, platformPostId: string): Promise<void> {
    const p = parsePostUri(platformPostId);
    if (!p) throw new Error(`Not a Bluesky post: ${platformPostId}`);
    const s = await this.opts.sessions(creds.accountId);
    await xrpc(this.pds(s), 'com.atproto.repo.deleteRecord', { json: { repo: s.did, collection: POST_COLLECTION, rkey: p.rkey } });
  }

  classifyError(raw: { status?: number; body?: unknown; thrown?: unknown }): PlatformError {
    if (raw.thrown !== undefined) return classifyBlueskyError(raw.thrown, 'create', this.now());
    const b = (raw.body ?? {}) as { error?: string; message?: string };
    return classifyBlueskyError(new XrpcError(raw.status ?? 0, b.error ?? 'HttpError', b.message ?? '', new Headers()), 'prepare', this.now());
  }

  // ----- helpers -----

  private pds(s: BlueskySession) { return { serviceUrl: s.pdsUrl, fetch: s.fetch }; }

  /** The uri and cid of a post this account made, for a reply. A post that is gone cannot be replied to. */
  private async strongRef(s: BlueskySession, uri: string): Promise<StrongRef> {
    const p = parsePostUri(uri);
    const r = p ? await this.getRecord(s, p.did, p.rkey) : null;
    if (!r?.cid) throw new XrpcError(400, 'InvalidRequest', 'The earlier part of this thread is no longer on Bluesky.', new Headers());
    return { uri: r.uri, cid: r.cid };
  }

  private async getRecord(s: BlueskySession, did: string, rkey: string): Promise<RecordOut | null> {
    try {
      return await xrpc<RecordOut>(this.pds(s), 'com.atproto.repo.getRecord', { params: { repo: did, collection: POST_COLLECTION, rkey } });
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 404)) return null;
      throw e;
    }
  }

  private async resolveHandle(handle: string): Promise<string | null> {
    try {
      const r = await xrpc<{ did: string }>({ serviceUrl: PUBLIC_APPVIEW, fetch: this.http }, 'com.atproto.identity.resolveHandle', { params: { handle }, timeoutMs: 10_000 });
      return r.did;
    } catch {
      return null; // an unknown handle stays plain text
    }
  }
}

function altTexts(v: unknown, n: number): string[] {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : ''));
  if (typeof v === 'string') return Array.from({ length: n }, (_, i) => (i === 0 ? v : ''));
  return [];
}

