// Sends the webhook deliveries that are due (migration 0042, docs/api.md). /api/webhooks/deliver runs this
// with the real database, token-box and safe-fetch; the tests run it with fakes. Each delivery is claimed
// (locked, attempt counted) by the database first, so two runs never send the same attempt twice.
import { SIGNATURE_HEADER, signatureFor } from './webhook-sign';
import { isSlackWebhook, slackBody } from './slack-message';

export type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

export interface DeliveryDeps {
  rpc: Rpc;
  /** Opens an endpoint's sealed secret. Throws when it can't (the key changed). */
  openSecret: (sealed: string, endpointId: string) => string;
  /**
   * One POST through safe-fetch. Throws when the address is refused or does not answer in time. Must ask
   * beforeSend after looking up the address and right before opening the request, and send nothing if it
   * answers false.
   */
  post: (url: URL, body: string, headers: Record<string, string>, beforeSend: () => Promise<boolean>) => Promise<{ status: number }>;
  now?: () => number;
}

interface Claimed { id: string; claim: string; endpointId: string; event: string; payload: unknown; attempt: number; url: string; secret: string }

/** The binding the secret is sealed under, so a sealed secret can't be moved to another endpoint. */
export const secretBinding = (endpointId: string) => `webhook-secret:${endpointId}`;

const reason = (e: unknown) => {
  // UrlRefused's messages are written for owners; anything else is a network error with internal detail.
  return e instanceof Error && e.name === 'UrlRefused' ? e.message : 'Could not connect.';
};

/** Records one attempt. True only when the database kept it, so a delivered event is never counted twice. */
async function record(deps: DeliveryDeps, d: Claimed, ok: boolean, status: number | null, error: string | null): Promise<boolean> {
  const { data, error: dbError } = await deps.rpc('webhook_record', { p_delivery_id: d.id, p_claim: d.claim, p_ok: ok, p_status: status, p_error: error });
  if (dbError) console.error('webhooks: could not record a delivery', d.id, dbError.message);
  return !dbError && data === true;
}

export async function deliverOne(deps: DeliveryDeps, d: Claimed): Promise<boolean> {
  let ok = false;
  let status: number | null = null;
  let error: string | null = null;
  let secret: string;
  try {
    secret = deps.openSecret(d.secret, d.endpointId);
  } catch {
    await record(deps, d, false, null, 'The secret could not be read. Remove this address and add it again.');
    return false;
  }
  // Asked by post right before the request opens (migration 0043): the address may have been removed or turned
  // off since the claim. If it was, or the question could not be answered, nothing is sent or recorded, and
  // the attempt is given back so it does not count toward the eight.
  let live: boolean | null = null;
  const beforeSend = async () => {
    const r = await deps.rpc('webhook_claim_live', { p_delivery_id: d.id, p_claim: d.claim });
    if (r.error) console.error('webhooks: could not check a claim', d.id, r.error.message);
    live = !r.error && r.data === true;
    return live;
  };
  const giveBack = async () => {
    const { error: releaseError } = await deps.rpc('webhook_release', { p_delivery_id: d.id, p_claim: d.claim });
    if (releaseError) console.error('webhooks: could not give back an attempt', d.id, releaseError.message);
    return false;
  };
  try {
    const url = new URL(d.url);
    const body = isSlackWebhook(url) ? slackBody(d.payload) : JSON.stringify(d.payload);
    const at = Math.floor((deps.now ?? Date.now)() / 1000);
    const res = await deps.post(url, body, {
      'content-type': 'application/json',
      [SIGNATURE_HEADER]: signatureFor(secret, body, at),
      'OwnYourPost-Event': d.event,
      'OwnYourPost-Delivery': d.id,
      'OwnYourPost-Attempt': String(d.attempt),
    }, beforeSend);
    status = res.status;
    ok = res.status >= 200 && res.status < 300;
    if (!ok) error = `Answered ${res.status}.`;
  } catch (e) {
    // The check said no (or could not be made): nothing was sent. A failure before the check, such as an
    // address that could not be found, is a real failed attempt and is recorded like any other.
    if (live === false || (e instanceof Error && e.name === 'SendCancelled')) return giveBack();
    error = reason(e);
  }
  return (await record(deps, d, ok, status, error)) && ok;
}

/** Claims up to `limit` due deliveries and sends them side by side. */
export async function deliverDue(deps: DeliveryDeps, limit = 25): Promise<{ sent: number; failed: number }> {
  const { data, error } = await deps.rpc('webhook_claim', { p_limit: limit });
  if (error) throw new Error(`webhook_claim: ${error.message}`);
  const claimed = (Array.isArray(data) ? data : []) as Claimed[];
  const results = await Promise.all(claimed.map((d) => deliverOne(deps, d)));
  return { sent: results.filter(Boolean).length, failed: results.filter((r) => !r).length };
}
