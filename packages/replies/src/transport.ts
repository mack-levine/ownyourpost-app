// How a private reply reaches Instagram. Two implementations:
// - FakeReplyTransport: records calls; used by every test and by local practice. Never touches a network.
// - MetaReplyTransport: the official Private Replies call. Built from Meta's page as read on 2026-12-16
//   (docs/platforms/instagram-replies.md). It refuses to run unless it is explicitly enabled AND the deployment's
//   REPLIES_NATIVE_TRANSPORT is "meta". Nothing in this build enables it.

export type SendOutcome =
  | { outcome: 'accepted'; messageId: string }
  | { outcome: 'retry'; reason: string; retryAfterSeconds: number }
  | { outcome: 'rejected'; reason: string }
  | { outcome: 'unknown'; reason: string };

export interface ReplyRequest { accountId: string; commentId: string; text: string }

export interface ReplyTransport {
  readonly name: string;
  send(r: ReplyRequest): Promise<SendOutcome>;
  /** When the comment was made, from an authorized read. Null when it cannot be read. */
  commentCreatedAt(accountId: string, commentId: string): Promise<string | null>;
}

export class FakeReplyTransport implements ReplyTransport {
  readonly name = 'fake';
  readonly calls: ReplyRequest[] = [];
  /** Decide the outcome per call; the default accepts. Throwing here simulates a crash after the request left. */
  next: (r: ReplyRequest, n: number) => SendOutcome | Promise<SendOutcome> = (_r, n) => ({ outcome: 'accepted', messageId: `fake-m-${n}` });
  createdAt: (commentId: string) => string | null = () => new Date().toISOString();
  async send(r: ReplyRequest): Promise<SendOutcome> {
    this.calls.push(r);
    return this.next(r, this.calls.length);
  }
  async commentCreatedAt(_a: string, commentId: string) { return this.createdAt(commentId); }
}

export interface MetaTransportOptions {
  enabled: boolean;
  env: Record<string, string | undefined>;
  graphVersion: string;
  tokenFor: (accountId: string) => Promise<string>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}

/** Meta's throttling codes from the rate-limiting page (2026-12-16): app, user, Pages, custom. */
const THROTTLE = new Set([4, 17, 32, 613]);

export class MetaReplyTransport implements ReplyTransport {
  readonly name = 'meta';
  constructor(private readonly o: MetaTransportOptions) {
    if (!o.enabled || o.env.REPLIES_NATIVE_TRANSPORT !== 'meta') throw new Error('The Meta reply transport is switched off in this build.');
  }

  async send(r: ReplyRequest): Promise<SendOutcome> {
    let token: string;
    // No token means no request left, so this is a plain refusal, not an unknown outcome.
    try { token = await this.o.tokenFor(r.accountId); } catch { return { outcome: 'rejected', reason: 'the Instagram account needs connecting again' }; }
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(`https://graph.facebook.com/${this.o.graphVersion}/${r.accountId}/messages`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient: { comment_id: r.commentId }, message: { text: r.text } }),
      });
    } catch {
      // The request may have reached Meta: never sent again automatically.
      return { outcome: 'unknown', reason: 'no answer from Instagram' };
    }
    type MetaBody = { message_id?: unknown; error?: { code?: unknown; is_transient?: unknown } };
    let body: MetaBody;
    try { body = ((await res.json()) ?? {}) as MetaBody; } catch { body = {}; }
    if (res.ok && typeof body.message_id === 'string' && body.message_id) return { outcome: 'accepted', messageId: body.message_id };
    if (res.ok) return { outcome: 'unknown', reason: 'Instagram answered without a message id' };
    const code = typeof body.error?.code === 'number' ? body.error.code : null;
    // Throttled: the call was refused, not delivered. Meta's usage header gives minutes to wait when it gives anything.
    if (code !== null && THROTTLE.has(code)) {
      const usage = res.headers.get('x-business-use-case-usage') ?? '';
      const minutes = Number(/"estimated_time_to_regain_access"\s*:\s*(\d+)/.exec(usage)?.[1] ?? 0);
      return { outcome: 'retry', reason: 'Instagram asked to slow down', retryAfterSeconds: Math.max(60, minutes * 60) };
    }
    if (res.status >= 500) return { outcome: 'unknown', reason: 'Instagram had a problem; it may or may not have sent' };
    return { outcome: 'rejected', reason: `Instagram refused the reply (${code ?? res.status})` };
  }

  async commentCreatedAt(accountId: string, commentId: string): Promise<string | null> {
    // UNVERIFIED (docs/platforms/instagram-replies.md, open question 2): the IG Comment node's `timestamp` field.
    let token: string;
    try { token = await this.o.tokenFor(accountId); } catch { return null; }
    try {
      const res = await (this.o.fetch ?? fetch)(`https://graph.facebook.com/${this.o.graphVersion}/${commentId}?fields=timestamp`, {
        headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const j = await res.json() as { timestamp?: unknown };
      return typeof j.timestamp === 'string' && !Number.isNaN(Date.parse(j.timestamp)) ? new Date(j.timestamp).toISOString() : null;
    } catch { return null; }
  }
}
