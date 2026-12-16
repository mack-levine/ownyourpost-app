// The Own Your Email side of Own Your Replies, as seen from Own Your Post (contract: docs/contracts/replies-v1.json).
//
// Calls go only to origins the administrator configured (REPLIES_EMAIL_ORIGINS); loopback only when explicitly allowed
// for local development. Redirects are refused, so an answer can never send a signed request or a secret elsewhere.
// Reads are retried with backoff; provisioning is safe to retry because Own Your Email keys it on an idempotency key.
// Nothing here logs a URL, a body or a secret.
import { createHash, createHmac, randomBytes } from 'node:crypto';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export const CONTRACT_VERSION = 1;
export const bodyDigest = (raw: string | Uint8Array) => createHash('sha256').update(raw).digest('hex');
export interface SignParts { method: string; path: string; timestamp: number; nonce: string; digest: string }
export const canonical = (p: SignParts) => ['OYR1', p.method.toUpperCase(), p.path, String(p.timestamp), p.nonce, p.digest].join('\n');
export const signRequest = (secret: string, p: SignParts) => createHmac('sha256', Buffer.from(secret, 'base64url')).update(canonical(p)).digest('base64url');

export type EmailErrorKind = 'untrusted' | 'unreachable' | 'unauthorized' | 'revoked' | 'not_confirmed' | 'not_found' | 'conflict' | 'invalid' | 'server';
export class EmailError extends Error {
  constructor(readonly kind: EmailErrorKind, readonly code: string, message: string, readonly retryable = false) {
    super(message);
    this.name = 'EmailError';
  }
}

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

/**
 * The origins Own Your Post may call, from a comma-separated list. Each must be a bare https origin (no path, query,
 * user name), or a loopback http origin when `allowLoopback` is set (local development and tests only).
 */
export function trustedOrigins(list: string | undefined, allowLoopback = false): string[] {
  const out: string[] = [];
  for (const raw of String(list ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    let u: URL;
    try { u = new URL(raw); } catch { continue; }
    if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) continue;
    if (u.protocol === 'https:' || (allowLoopback && LOOPBACK.test(u.origin))) out.push(u.origin);
  }
  return [...new Set(out)];
}

export interface Grant { origin: string; keyId: string; secret: string }
export interface GrantInfo { status: 'pending' | 'active' | 'revoked'; brand: { name: string }; list: { name: string } }
export interface OfferInput { title: string; body: string; resource_url: string; signup_text: string; signup: boolean }
export interface ProvisionInput { destinationId: string; revision: number; idempotencyKey: string; name: string; offer: OfferInput }
export interface EmailCampaign { ref: string; status: 'active' | 'paused' | 'archived'; revision: number; destination_id: string; offer_url: string }
export interface EmailSummary {
  metric_version: number; as_of: string; status: string;
  new_confirmed: number; returning_confirmed: number; new_still_subscribed: number; waiting_for_confirmation: number;
}

export interface EmailClientOptions {
  trusted: string[];
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const MAX_BODY = 64 * 1024;

export class EmailClient {
  private readonly http: Fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(private readonly o: EmailClientOptions) {
    this.http = o.fetch ?? fetch;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** The origin, if it is one of the trusted ones. Throws otherwise. */
  checkOrigin(origin: string): string {
    let o = '';
    try { o = new URL(origin).origin; } catch { /* below */ }
    if (!o || !this.o.trusted.includes(o)) throw new EmailError('untrusted', 'untrusted_origin', 'That Own Your Email address is not one this Own Your Post is set up to talk to.');
    return o;
  }

  private async send(origin: string, method: string, path: string, body: unknown, grant: Grant | null): Promise<unknown> {
    const base = this.checkOrigin(origin);
    const raw = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (raw) headers['content-type'] = 'application/json';
    if (grant) {
      if (this.checkOrigin(grant.origin) !== base) throw new EmailError('untrusted', 'origin_mismatch', 'This connection belongs to a different Own Your Email.');
      const timestamp = this.now();
      const nonce = randomBytes(18).toString('base64url');
      Object.assign(headers, {
        'x-oyr-key': grant.keyId, 'x-oyr-timestamp': String(timestamp), 'x-oyr-nonce': nonce,
        'x-oyr-signature': signRequest(grant.secret, { method, path, timestamp, nonce, digest: bodyDigest(raw) }),
      });
    }
    let res: Response;
    try {
      res = await this.http(base + path, { method, headers, body: raw || undefined, redirect: 'error', signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000) });
    } catch {
      throw new EmailError('unreachable', 'unreachable', 'Own Your Email did not answer.', true);
    }
    const text = (await res.text()).slice(0, MAX_BODY);
    let json: Record<string, unknown>;
    try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (res.ok) return json;
    const err = (json.error && typeof json.error === 'object' ? json.error : {}) as { code?: string; message?: string };
    const code = String(err.code ?? `http_${res.status}`);
    const message = String(err.message ?? 'Own Your Email refused the request.').slice(0, 300);
    if (res.status >= 500 || res.status === 429) throw new EmailError('server', code, 'Own Your Email had a problem. It will be tried again.', true);
    if (code === 'revoked') throw new EmailError('revoked', code, message);
    if (code === 'not_confirmed') throw new EmailError('not_confirmed', code, message);
    if (res.status === 401 || code === 'stale' || code === 'replayed') throw new EmailError('unauthorized', code, message, code === 'stale' || code === 'replayed');
    if (res.status === 404) throw new EmailError('not_found', code, message);
    if (res.status === 409) throw new EmailError('conflict', code, message);
    throw new EmailError('invalid', code, message);
  }

  /** Retries what is safe to retry: up to three tries, with growing waits. */
  private async retrying<T>(fn: () => Promise<T>): Promise<T> {
    const waits = [400, 1500];
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (!(e instanceof EmailError) || !e.retryable || i >= waits.length) throw e;
        await this.sleep(waits[i]! + Math.floor(Math.random() * 200));
      }
    }
  }

  /** Trades a one-time code for a grant. Not retried: the code works once. */
  async pair(origin: string, code: string, peer: { origin: string; workspaceId: string; workspaceName: string }): Promise<Grant & GrantInfo> {
    const o = this.checkOrigin(origin);
    const out = await this.send(o, 'POST', '/api/replies/v1/pair', { code: code.trim(), peer: { origin: peer.origin, workspace_id: peer.workspaceId, workspace_name: peer.workspaceName } }, null) as { contract_version?: number; grant?: Record<string, unknown> };
    const g = out.grant ?? {};
    if (out.contract_version !== CONTRACT_VERSION || typeof g.key_id !== 'string' || typeof g.secret !== 'string') throw new EmailError('invalid', 'bad_answer', 'Own Your Email answered in a way this version does not understand.');
    return { origin: o, keyId: g.key_id, secret: g.secret, ...readGrant(g) };
  }

  async grant(g: Grant): Promise<GrantInfo> {
    return readGrant(((await this.retrying(() => this.send(g.origin, 'GET', '/api/replies/v1/grant', undefined, g))) as { grant?: unknown }).grant);
  }
  async confirm(g: Grant): Promise<GrantInfo> {
    return readGrant(((await this.retrying(() => this.send(g.origin, 'POST', '/api/replies/v1/grant/confirm', {}, g))) as { grant?: unknown }).grant);
  }
  async revoke(g: Grant): Promise<void> {
    await this.retrying(() => this.send(g.origin, 'DELETE', '/api/replies/v1/grant', undefined, g));
  }

  async provision(g: Grant, p: ProvisionInput): Promise<{ campaign: EmailCampaign; created: boolean }> {
    const out = await this.retrying(() => this.send(g.origin, 'POST', '/api/replies/v1/campaigns', {
      destination_id: p.destinationId, revision: p.revision, idempotency_key: p.idempotencyKey, name: p.name, offer: p.offer,
    }, g)) as { campaign?: EmailCampaign; created?: boolean };
    return { campaign: readCampaign(out.campaign, this.checkOrigin(g.origin)), created: !!out.created };
  }

  async read(g: Grant, ref: string): Promise<{ campaign: EmailCampaign; summary: EmailSummary }> {
    if (!/^oyrc_[A-Za-z0-9_-]{8,64}$/.test(ref)) throw new EmailError('invalid', 'bad_ref', 'Not a campaign reference.');
    const out = await this.retrying(() => this.send(g.origin, 'GET', `/api/replies/v1/campaigns/${ref}`, undefined, g)) as { campaign?: EmailCampaign; summary?: EmailSummary };
    return { campaign: readCampaign(out.campaign, this.checkOrigin(g.origin)), summary: readSummary(out.summary) };
  }

  async setStatus(g: Grant, ref: string, status: 'active' | 'paused' | 'archived'): Promise<EmailCampaign> {
    if (!/^oyrc_[A-Za-z0-9_-]{8,64}$/.test(ref)) throw new EmailError('invalid', 'bad_ref', 'Not a campaign reference.');
    const out = await this.retrying(() => this.send(g.origin, 'POST', `/api/replies/v1/campaigns/${ref}/status`, { status }, g)) as { campaign?: EmailCampaign };
    return readCampaign(out.campaign, this.checkOrigin(g.origin));
  }
}

function readGrant(v: unknown): GrantInfo {
  const g = (v ?? {}) as Record<string, unknown>;
  const status = g.status === 'active' || g.status === 'pending' || g.status === 'revoked' ? g.status : null;
  const name = (x: unknown) => String((x as { name?: unknown } | undefined)?.name ?? '').slice(0, 120);
  if (!status) throw new EmailError('invalid', 'bad_answer', 'Own Your Email answered without a connection status.');
  return { status, brand: { name: name(g.brand) }, list: { name: name(g.list) } };
}

/** A campaign as Own Your Email described it. Its offer page must be on the same Own Your Email. */
function readCampaign(v: unknown, origin: string): EmailCampaign {
  const c = (v ?? {}) as Record<string, unknown>;
  const url = String(c.offer_url ?? '');
  let ok: boolean;
  try { const u = new URL(url); ok = u.origin === origin && /^\/r\/[A-Za-z0-9_-]{16,40}$/.test(u.pathname) && !u.search && !u.hash; } catch { ok = false; }
  if (typeof c.ref !== 'string' || !/^oyrc_[A-Za-z0-9_-]{8,64}$/.test(c.ref) || !ok || !['active', 'paused', 'archived'].includes(String(c.status))) {
    throw new EmailError('invalid', 'bad_answer', 'Own Your Email answered with a campaign this version cannot use.');
  }
  return { ref: c.ref, status: c.status as EmailCampaign['status'], revision: Number(c.revision), destination_id: String(c.destination_id ?? ''), offer_url: url };
}

function readSummary(v: unknown): EmailSummary {
  const s = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown) => {
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0) throw new EmailError('invalid', 'bad_answer', 'Own Your Email sent totals this version cannot read.');
    return x;
  };
  if (s.metric_version !== 1 || typeof s.as_of !== 'string' || Number.isNaN(Date.parse(s.as_of))) throw new EmailError('invalid', 'bad_answer', 'Own Your Email sent totals in a version this app does not know.');
  return {
    metric_version: 1, as_of: s.as_of, status: String(s.status ?? ''),
    new_confirmed: n(s.new_confirmed), returning_confirmed: n(s.returning_confirmed), new_still_subscribed: n(s.new_still_subscribed), waiting_for_confirmation: n(s.waiting_for_confirmation),
  };
}
