// Webhook signatures (migration 0042, docs/api.md). Each request carries
//   OwnYourPost-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint's secret>
// The time is signed with the body, so a receiver can refuse an old request someone recorded and sent again.
// Pure, so the format is tested here and the receiver's side in docs/api.md can be checked against it.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'OwnYourPost-Signature';
/** How old a signed time a receiver should accept, in seconds. */
export const SIGNATURE_TOLERANCE_SEC = 300;

/** A new endpoint secret: shown to the owner once, then kept only sealed. */
export function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function signatureFor(secret: string, body: string, unixSeconds: number): string {
  const mac = createHmac('sha256', secret).update(`${unixSeconds}.${body}`).digest('hex');
  return `t=${unixSeconds},v1=${mac}`;
}

/** What a receiver does: true only for a matching signature made within the tolerance. */
export function verifySignature(secret: string, body: string, header: string | null, nowSeconds: number, toleranceSec = SIGNATURE_TOLERANCE_SEC): boolean {
  const parts = new Map((header ?? '').split(',').map((p) => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
  }));
  const t = Number(parts.get('t'));
  const v1 = parts.get('v1') ?? '';
  if (!Number.isInteger(t) || Math.abs(nowSeconds - t) > toleranceSec || !/^[0-9a-f]{64}$/.test(v1)) return false;
  const want = Buffer.from(signatureFor(secret, body, t).split('v1=')[1]!, 'hex');
  return timingSafeEqual(want, Buffer.from(v1, 'hex'));
}
