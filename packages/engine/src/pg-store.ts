// EngineStore over the engine_* SQL functions (supabase/migrations/0003_publishing_engine.sql).
// `rpc` calls one function as the service role and returns its rows; a scalar function returns one row.
import { tagKey } from '@sentstamp/connectors';
import type { BucketRule } from './limiter';
import type { TargetStatus } from './states';
import type {
  Actor, Alert, AlertInput, AttemptRecord, EngineAccount, EngineStore, EngineTarget, Expect, SentWords, TargetFilter, TargetPatch, ThreadPart,
} from './types';

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown[]>;

/** Adapter for supabase-js: `supabaseRpc(adminClient())`. */
export function supabaseRpc(client: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> }): Rpc {
  return async (fn, args) => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return Array.isArray(data) ? data : [data];
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actorId = (a: Actor) => (a.id && UUID.test(a.id) ? a.id : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

type Row = Record<string, unknown>;

export function rowToTarget(r: Row): EngineTarget {
  return {
    id: String(r.id), postId: String(r.post_id), workspaceId: String(r.workspace_id), accountId: String(r.account_id),
    status: r.status as TargetStatus,
    caption: String(r.caption ?? ''), postType: r.post_type as EngineTarget['postType'],
    overrides: (r.overrides ?? {}) as EngineTarget['overrides'], disclosure: (r.disclosure ?? {}) as EngineTarget['disclosure'],
    media: (r.media ?? []) as EngineTarget['media'],
    scheduledAt: Number(r.scheduled_at), dueAt: Number(r.due_at), scheduledBy: r.scheduled_by as EngineTarget['scheduledBy'],
    timeSensitive: Boolean(r.time_sensitive), priority: Number(r.priority),
    generation: Number(r.generation), attemptCount: Number(r.attempt_count), failures: Number(r.failures), rerenders: Number(r.rerenders),
    firstAttemptAt: num(r.first_attempt_at), attemptStartedAt: num(r.attempt_started_at), retryDeadline: num(r.retry_deadline),
    leaseUntil: num(r.lease_until), claimToken: (r.claim_token as string | null) ?? null,
    nextCheckAt: num(r.next_check_at), checkDeadline: num(r.check_deadline), pollCount: Number(r.poll_count),
    platformPostId: (r.platform_post_id as string | null) ?? null, permalink: (r.permalink as string | null) ?? null,
    confirmation: (r.confirmation as EngineTarget['confirmation']) ?? null, publishedAt: num(r.published_at),
    lastError: (r.last_error as EngineTarget['lastError']) ?? null,
    alertedAt: num(r.alerted_at), preflightAt: num(r.preflight_at), quotaMoves: Number(r.quota_moves),
    jobSeq: Number(r.job_seq), jobDueAt: num(r.job_due_at), jobRunId: (r.job_run_id as string | null) ?? null,
    ...(r.by_hand ? { byHand: true } : {}),
  };
}

export class PgStore implements EngineStore {
  constructor(protected readonly rpc: Rpc) {}

  protected async one<T>(fn: string, args: Record<string, unknown> = {}): Promise<T | null> {
    const rows = await this.rpc(fn, args);
    return (rows[0] ?? null) as T | null;
  }

  async now(): Promise<number> {
    return Number(await this.one('engine_now_ms'));
  }

  async getTarget(id: string): Promise<EngineTarget | null> {
    const r = await this.one<Row>('engine_get_target', { p_id: id });
    return r ? rowToTarget(r) : null;
  }

  async getAccount(id: string): Promise<EngineAccount | null> {
    const r = await this.one<EngineAccount & { people?: { name: string; handle: string }[] }>('engine_get_account', { p_id: id });
    if (!r) return null;
    const { people, ...account } = r;
    // Tagged people's handles on this platform, by the same name key the words are read with.
    const tags = people?.length ? Object.fromEntries(people.map((p) => [tagKey(p.name), p.handle])) : null;
    return { ...account, tokenExpiresAt: num(r.tokenExpiresAt), ...(tags ? { tags } : {}) };
  }

  async listTargets(f: TargetFilter): Promise<EngineTarget[]> {
    return ((await this.rpc('engine_list_targets', { p_filter: f })) as Row[]).map(rowToTarget);
  }

  async update(id: string, expect: Expect, to: TargetStatus | null, patch: TargetPatch, reason: string, actor: Actor): Promise<EngineTarget | null> {
    const r = await this.one<Row>('engine_update_target', {
      p_id: id, p_expect: expect, p_to: to, p_patch: patch, p_reason: reason, p_actor_kind: actor.kind, p_actor_id: actorId(actor),
    });
    return r ? rowToTarget(r) : null;
  }

  async claim(id: string, generation: number, claimToken: string, leaseMs: number): Promise<EngineTarget | null> {
    const r = await this.one<Row>('engine_claim', { p_id: id, p_generation: generation, p_token: claimToken, p_lease_ms: leaseMs });
    return r ? rowToTarget(r) : null;
  }

  async recordAttempt(a: AttemptRecord): Promise<void> {
    await this.rpc('engine_record_attempt', { p: a });
  }

  async saveThreadProgress(id: string, generation: number, posted: ThreadPart[]): Promise<boolean> {
    return (await this.one<boolean>('engine_thread_progress', { p_id: id, p_generation: generation, p_posted: posted })) === true;
  }

  async saveSentWords(id: string, generation: number, words: SentWords): Promise<boolean> {
    return (await this.one<boolean>('engine_sent_words', { p_id: id, p_generation: generation, p_words: words })) === true;
  }

  async setAccountStatus(accountId: string, status: EngineAccount['status'], actor: Actor): Promise<void> {
    await this.rpc('engine_set_account_status', { p_id: accountId, p_status: status, p_actor_kind: actor.kind, p_actor_id: actorId(actor) });
  }

  async takeTokens(rules: BucketRule[]): Promise<{ ok: true } | { ok: false; waitMs: number }> {
    if (!rules.length) return { ok: true };
    const r = await this.one<{ ok: boolean; waitMs?: number }>('engine_take_tokens', { p_rules: rules });
    return r?.ok ? { ok: true } : { ok: false, waitMs: Number(r?.waitMs ?? 1000) };
  }

  async openAlert(a: AlertInput): Promise<{ alert: Alert; created: boolean }> {
    const r = await this.one<{ alert: Alert; created: boolean }>('engine_open_alert', { p: a });
    if (!r) throw new Error('engine_open_alert returned nothing');
    return r;
  }

  async markNotified(alertId: string): Promise<void> {
    await this.rpc('engine_mark_notified', { p_id: alertId });
  }

  async resolveAlerts(match: { targetId?: string; accountId?: string; dedupeKey?: string }): Promise<number> {
    return Number(await this.one('engine_resolve_alerts', { p: match }));
  }

  async listOpenAlerts(workspaceId?: string): Promise<Alert[]> {
    return (await this.rpc('engine_list_open_alerts', { p_workspace_id: workspaceId ?? null })) as Alert[];
  }
}
