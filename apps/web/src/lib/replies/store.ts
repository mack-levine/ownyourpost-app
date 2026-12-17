import 'server-only';
// Where Own Your Replies keeps its rows (migration 0067): the database functions, and the few reads the screens need.
// Production: the service role, called only after lib/auth.ts has checked the person's role in the business; the
// database functions check that role again (p_actor). Practice mode: the same functions on a local PGlite.
import { adminClient } from '@/lib/supabase/admin';
import { practiceMode } from '@/lib/dev/fixture-client';

export interface Connection {
  id: string; workspace_id: string; email_origin: string; key_id: string; email_brand_name: string; email_list_name: string;
  status: 'pending' | 'active' | 'revoked'; created_at: string; confirmed_at: string | null;
}

/** `word` is the comment word the owner set their DM tool to; kept for the suggestions only (link mode reads no comments). */
export interface Offer { name: string; title: string; body: string; resource_url: string; signup_text: string; signup: boolean; word?: string }

export interface Campaign {
  id: string; workspace_id: string; target_id: string; connection_id: string; mode: 'link' | 'native';
  status: 'draft' | 'active' | 'paused' | 'archived'; revision: number; offer: Offer;
  email_ref: string | null; offer_url: string | null; provisioned_revision: number | null;
  keyword: string | null; reply_text: string | null; expires_at: string | null; volume_cap: number | null;
  approved_revision: number | null;
  summary: { new_confirmed: number; returning_confirmed: number; new_still_subscribed: number; waiting_for_confirmation: number; metric_version: number } | null;
  summary_as_of: string | null; summary_checked_at: string | null; summary_error: string | null;
  native_matched: number; native_accepted: number; native_unknown: number; native_failed: number;
  created_at: string; updated_at: string;
}

/** A refusal from a database function, by its code (e.g. not_allowed, not_connected). */
export class StoreError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'StoreError'; }
}

const CODE = /^[a-z_]{3,40}$/;
const codeOf = (message: string) => (CODE.test(message.trim()) ? message.trim() : 'failed');

const CAMPAIGN_COLS = `id, workspace_id, target_id, connection_id, mode, status, revision, offer, email_ref, offer_url, provisioned_revision,
  keyword, reply_text, expires_at, volume_cap, approved_revision, summary, summary_as_of, summary_checked_at, summary_error,
  native_matched, native_accepted, native_unknown, native_failed, created_at, updated_at`;
const CONNECTION_COLS = 'id, workspace_id, email_origin, key_id, email_brand_name, email_list_name, status, created_at, confirmed_at';

async function practice() {
  const { practiceDb } = await import('@/lib/dev/replies-practice');
  return practiceDb();
}

/** Calls one Replies database function with named arguments. */
export async function call<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
  if (!/^replies_[a-z_]+$/.test(fn)) throw new StoreError('bad_function');
  if (practiceMode()) {
    const db = await practice();
    const keys = Object.keys(args);
    const values = keys.map((k) => { const v = args[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
    try {
      const { rows } = await db.query<{ v: unknown }>(`select to_jsonb(${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) as v`, values);
      return rows[0]?.v as T;
    } catch (e) {
      throw new StoreError(codeOf((e as Error).message));
    }
  }
  const { data, error } = await adminClient().rpc(fn, args);
  if (error) throw new StoreError(codeOf(error.message));
  return data as T;
}

/** The business's connection that is not ended, if any. */
export async function connectionOf(workspaceId: string): Promise<Connection | null> {
  if (practiceMode()) {
    const db = await practice();
    const { rows } = await db.query<Connection>(`select ${CONNECTION_COLS} from email_connections where workspace_id = $1 and status <> 'revoked'`, [workspaceId]);
    return rows[0] ?? null;
  }
  const { data } = await adminClient().from('email_connections').select(CONNECTION_COLS).eq('workspace_id', workspaceId).neq('status', 'revoked').maybeSingle();
  return (data as Connection | null) ?? null;
}

/** Offers in the business, newest first; optionally only those on some destinations. Archived ones are included. */
export async function campaignsOf(workspaceId: string, o: { targetIds?: string[]; limit?: number } = {}): Promise<Campaign[]> {
  const limit = Math.min(o.limit ?? 50, 200);
  if (o.targetIds && !o.targetIds.length) return [];
  if (practiceMode()) {
    const db = await practice();
    const { rows } = await db.query<Campaign>(
      `select ${CAMPAIGN_COLS} from reply_campaigns where workspace_id = $1 ${o.targetIds ? 'and target_id = any($3::uuid[])' : ''} order by created_at desc limit $2`,
      o.targetIds ? [workspaceId, limit, o.targetIds] : [workspaceId, limit]);
    return rows.map(dates);
  }
  let query = adminClient().from('reply_campaigns').select(CAMPAIGN_COLS).eq('workspace_id', workspaceId);
  if (o.targetIds) query = query.in('target_id', o.targetIds);
  const { data } = await query.order('created_at', { ascending: false }).limit(limit);
  return (data ?? []) as Campaign[];
}

export async function campaignById(workspaceId: string, id: string): Promise<Campaign | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (practiceMode()) {
    const db = await practice();
    const { rows } = await db.query<Campaign>(`select ${CAMPAIGN_COLS} from reply_campaigns where workspace_id = $1 and id = $2`, [workspaceId, id]);
    return rows[0] ? dates(rows[0]) : null;
  }
  const { data } = await adminClient().from('reply_campaigns').select(CAMPAIGN_COLS).eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
  return (data as Campaign | null) ?? null;
}

/** Instagram destinations of one post in this business, with the account's handle (for the offer screens). */
export interface Destination { target_id: string; handle: string; status: string; platform_post_id: string | null }
export async function instagramDestinations(workspaceId: string, postId: string): Promise<Destination[]> {
  if (practiceMode()) {
    const db = await practice();
    const { rows } = await db.query<Destination>(
      `select t.id as target_id, a.handle, t.status::text as status, t.platform_post_id from post_targets t join posts p on p.id = t.post_id
         join social_accounts a on a.id = t.account_id where p.id = $1 and p.workspace_id = $2 and a.platform = 'instagram' and a.removed_at is null`, [postId, workspaceId]);
    return rows;
  }
  const { data } = await adminClient().from('post_targets').select('id, status, platform_post_id, posts!inner(workspace_id), social_accounts!inner(handle, platform, removed_at)')
    .eq('post_id', postId).eq('posts.workspace_id', workspaceId).eq('social_accounts.platform', 'instagram').is('social_accounts.removed_at', null);
  return ((data ?? []) as unknown as { id: string; status: string; platform_post_id: string | null; social_accounts: { handle: string } }[])
    .map((r) => ({ target_id: r.id, handle: r.social_accounts.handle, status: r.status, platform_post_id: r.platform_post_id }));
}

// PGlite returns Date objects for timestamps; the screens expect ISO strings as Supabase gives them.
function dates(c: Campaign): Campaign {
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string | null));
  return { ...c, expires_at: iso(c.expires_at), summary_as_of: iso(c.summary_as_of), summary_checked_at: iso(c.summary_checked_at), created_at: iso(c.created_at)!, updated_at: iso(c.updated_at)! };
}
