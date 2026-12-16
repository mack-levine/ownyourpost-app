import 'server-only';
// Own Your Replies in the app: connecting a business to one Own Your Email brand and list, making an offer for a post's
// Instagram destination, and reading its totals back (docs/replies.md). Every call to Own Your Email is signed with the
// connection's key and goes only to an origin in REPLIES_EMAIL_ORIGINS. Nothing here sends a message to anyone.
//
// Off unless REPLIES_ENABLED=on. Native replies (Own Your Post answering comments itself) are separate and stay off
// unless REPLIES_NATIVE=on and the Meta adapter is enabled (docs/platforms/instagram-replies.md).
import { EmailClient, EmailError, trustedOrigins, type Grant, type OfferInput } from '@sentstamp/replies';
import { practiceMode } from '@/lib/dev/fixture-client';
import { open, seal, tokenKey } from '@/lib/token-box';
import { call, campaignById, connectionOf, StoreError, type Campaign, type Connection, type Offer } from './store';

type Env = Record<string, string | undefined>;

export const repliesOn = (env: Env = process.env) => env.REPLIES_ENABLED === 'on';

/** Why native replies can't be picked here, in plain words; null when they can. */
export function nativeUnavailable(env: Env = process.env): string | null {
  if (env.REPLIES_NATIVE !== 'on') return 'Automatic replies are not switched on for this Own Your Post yet. They need Meta’s approval first. Use the link with the DM tool you already have.';
  if (env.REPLIES_NATIVE_TRANSPORT !== 'meta') return 'Automatic replies are switched on, but sending through Instagram is not. Nothing would go out.';
  return null;
}

function key(env: Env = process.env): Buffer {
  // Practice mode has no secrets set; its sealed values are throwaway and stay on this computer.
  if (practiceMode() && !env.TOKEN_KEY && !env.UPLOAD_SIGNING_SECRET) return Buffer.alloc(32, 7);
  return tokenKey(env);
}
const boundTo = (keyId: string) => `email-connection:${keyId}`;

export function emailClient(env: Env = process.env): EmailClient {
  // Loopback addresses only for development on this computer, never in a deployed app.
  return new EmailClient({ trusted: trustedOrigins(env.REPLIES_EMAIL_ORIGINS, env.NODE_ENV === 'development') });
}
export const allowedOrigins = (env: Env = process.env) => trustedOrigins(env.REPLIES_EMAIL_ORIGINS, env.NODE_ENV === 'development');

function appOrigin(env: Env = process.env): string {
  try { return new URL(env.APP_URL ?? '').origin; } catch { return 'http://localhost:3111'; }
}

const CODE_WORDS = 'That code didn’t work. A code works once and lasts 15 minutes: make a new one in Own Your Email.';

/** Plain words for a refusal, for the person on the screen. */
export function explain(e: unknown): string {
  if (e instanceof EmailError) {
    if (e.code === 'invalid_code') return CODE_WORDS;
    switch (e.kind) {
      case 'untrusted': return 'That Own Your Email address is not one this Own Your Post is set up to talk to. Check the address, or ask whoever runs Own Your Post to add it.';
      case 'unreachable': case 'server': return 'Own Your Email did not answer. Nothing changed. Try again in a minute.';
      case 'revoked': return 'This connection was ended in Own Your Email. Connect again to make new offers.';
      case 'not_found': return e.code === 'invalid_code' ? CODE_WORDS : 'Own Your Email could not find that.';
      default: return e.message || 'Own Your Email refused that. Nothing changed.';
    }
  }
  if (e instanceof StoreError) {
    const words: Record<string, string> = {
      not_allowed: 'Your role in this business can’t do that.',
      already_connected: 'This business is already connected to an Own Your Email list. End that connection first.',
      bad_connection: 'Own Your Email sent a connection this version can’t use.',
      unknown_connection: 'That connection is gone. Reload the page.',
      not_connected: 'Connect this business to Own Your Email first (Settings, Own Your Replies).',
      unknown_target: 'That post or account is not in this business.',
      not_instagram: 'Offers work on Instagram destinations only.',
      bad_offer: 'Give the offer a title of 120 characters or fewer, and an https link if you add one.',
      bad_native: 'An automatic reply needs a keyword, words with {offer_link} in them, an end date and a cap.',
      other_mode: 'This destination already has an offer of the other kind. End it first.',
      archived: 'That offer has ended.',
      not_provisioned: 'The link isn’t ready yet. Press “Get the link” first.',
      not_approved: 'The reply needs approval first.',
    };
    return words[e.code] ?? 'That didn’t work. Nothing changed. Try again.';
  }
  return 'That didn’t work. Nothing changed. Try again.';
}

async function grantOf(connectionId: string): Promise<Grant> {
  const s = await call<{ origin: string; key_id: string; ciphertext: string } | null>('replies_connection_secret', { p_connection_id: connectionId });
  if (!s) throw new StoreError('not_connected');
  return { origin: s.origin, keyId: s.key_id, secret: open(key(), s.ciphertext, boundTo(s.key_id)) };
}

// ---------- Connection ----------

/** Trades the code from Own Your Email for a key, and records a pending connection showing the brand and list names. */
export async function beginConnection(actor: string, workspace: { id: string; name: string }, emailOrigin: string, code: string): Promise<Connection> {
  const client = emailClient();
  if (!/^oyrp_[A-Za-z0-9_-]{20,64}$/.test(code.trim())) throw new EmailError('invalid', 'invalid_code', CODE_WORDS);
  const g = await client.pair(emailOrigin, code, { origin: appOrigin(), workspaceId: workspace.id, workspaceName: workspace.name });
  try {
    await call('replies_connection_begin', {
      p_actor: actor, p_workspace_id: workspace.id, p_origin: g.origin, p_key_id: g.keyId, p_ciphertext: seal(key(), g.secret, boundTo(g.keyId)),
      p_brand: g.brand.name, p_list: g.list.name,
    });
  } catch (e) {
    // Not recorded here, so the key would be useless: ask Own Your Email to drop it.
    await client.revoke(g).catch(() => {});
    throw e;
  }
  return (await connectionOf(workspace.id))!;
}

/** After the person saw the brand and list names: confirms on both sides. */
export async function confirmConnection(actor: string, workspaceId: string, connectionId: string) {
  const g = await grantOf(connectionId);
  const info = await emailClient().confirm(g);
  if (info.status !== 'active') throw new EmailError('revoked', 'revoked', 'Own Your Email did not confirm this connection.');
  await call('replies_connection_confirm', { p_actor: actor, p_workspace_id: workspaceId, p_connection_id: connectionId });
}

/** Ends the connection here; tells Own Your Email too. Returns false when Own Your Email could not be told. */
export async function endConnection(actor: string, workspaceId: string, connectionId: string): Promise<boolean> {
  let told = true;
  try { await emailClient().revoke(await grantOf(connectionId)); } catch { told = false; }
  await call('replies_connection_end', { p_actor: actor, p_workspace_id: workspaceId, p_connection_id: connectionId });
  return told;
}

// ---------- Offers ----------

export interface OfferForm { offer: Offer; mode: 'link' }

const asInput = (o: Offer): OfferInput => ({ title: o.title, body: o.body, resource_url: o.resource_url, signup_text: o.signup_text, signup: o.signup });

/** Saves the link-mode offer for one Instagram destination, then gets its link from Own Your Email. */
export async function saveLinkOffer(actor: string, workspaceId: string, targetId: string, offer: Offer): Promise<{ campaign: Campaign; linked: boolean; error?: string }> {
  const before = (await call<Campaign>('replies_campaign_save', {
    p_actor: actor, p_workspace_id: workspaceId, p_target_id: targetId, p_mode: 'link', p_offer: offer,
    p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null,
  }));
  return provision(workspaceId, before);
}

/**
 * Gets the link for the campaign's current revision. Safe to repeat: Own Your Email keys it on the campaign and
 * revision, so a retry after a lost answer gets the same link. A new revision gets a new link; the old one is paused
 * at Own Your Email (its page stays up with sign-up closed).
 */
export async function provision(workspaceId: string, c: Campaign): Promise<{ campaign: Campaign; linked: boolean; error?: string }> {
  if (c.provisioned_revision === c.revision && c.offer_url) return { campaign: c, linked: true };
  const oldRef = c.email_ref;
  try {
    const g = await grantOf(c.connection_id);
    const client = emailClient();
    const { campaign } = await client.provision(g, {
      destinationId: c.target_id, revision: c.revision, idempotencyKey: `${c.id}:r${c.revision}`, name: c.offer.name || c.offer.title, offer: asInput(c.offer),
    });
    await call('replies_campaign_provisioned', { p_campaign_id: c.id, p_revision: c.revision, p_ref: campaign.ref, p_url: campaign.offer_url });
    if (oldRef && oldRef !== campaign.ref) await client.setStatus(g, oldRef, 'paused').catch(() => {});
    return { campaign: (await campaignById(workspaceId, c.id))!, linked: true };
  } catch (e) {
    return { campaign: c, linked: false, error: explain(e) };
  }
}

/**
 * Reads the offer's totals from Own Your Email and keeps them. When it can't, keeps the last totals and records why,
 * so the screen can say how old they are. At most once a minute per offer.
 */
export async function refresh(workspaceId: string, c: Campaign, force = false): Promise<Campaign> {
  if (!c.email_ref) return c;
  if (!force && c.summary_checked_at && Date.now() - new Date(c.summary_checked_at).getTime() < 60_000) return c;
  try {
    const { summary } = await emailClient().read(await grantOf(c.connection_id), c.email_ref);
    await call('replies_campaign_summary_save', { p_campaign_id: c.id, p_summary: summary, p_as_of: summary.as_of, p_error: null });
  } catch (e) {
    await call('replies_campaign_summary_save', { p_campaign_id: c.id, p_summary: null, p_as_of: null, p_error: explain(e).slice(0, 300) }).catch(() => {});
  }
  return (await campaignById(workspaceId, c.id)) ?? c;
}

/**
 * Pause, resume or end an offer. Stopping takes effect here at once; Own Your Email is told next (it closes sign-up on
 * the page). Resuming asks Own Your Email first, so the page never reopens without the record here agreeing.
 */
export async function setOfferStatus(actor: string, workspaceId: string, c: Campaign, status: 'active' | 'paused' | 'archived'): Promise<{ warning?: string }> {
  if (status === 'active') {
    if (c.email_ref) await emailClient().setStatus(await grantOf(c.connection_id), c.email_ref, 'active');
    await call('replies_campaign_set_status', { p_actor: actor, p_workspace_id: workspaceId, p_campaign_id: c.id, p_status: 'active' });
    return {};
  }
  await call('replies_campaign_set_status', { p_actor: actor, p_workspace_id: workspaceId, p_campaign_id: c.id, p_status: status });
  if (!c.email_ref) return {};
  try {
    await emailClient().setStatus(await grantOf(c.connection_id), c.email_ref, status);
    return {};
  } catch (e) {
    return { warning: `Stopped here, but Own Your Email was not told yet: ${explain(e)} The page may still take sign-ups until it is. Press the button again to retry.` };
  }
}

// ---------- Words for the composer ----------

/** A caption line and a DM-tool reply the owner can copy. Never inserted into a post without them pressing a button. */
export function suggestions(keyword: string, offerUrl: string | null) {
  const word = keyword.trim().toUpperCase() || 'MENU';
  return {
    caption: `Comment ${word} and we’ll send you the link.`,
    reply: `Here you go! ${offerUrl ?? '{offer_link}'}`,
  };
}
