// PgStore plus the seeding and inspection the simulation needs. Tests only: it writes tables directly.
import { PgStore, rowToTarget, type Rpc } from '../pg-store';
import type { SimStore, StoreSnapshot } from '../memory-store';
import type { TargetStatus } from '../states';
import type { ActorKind, Alert, AttemptRecord, EngineAccount, EngineTarget } from '../types';

export type Sql = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const SIM_ORG = '00000000-0000-4000-8000-0000000000f0';

export class PgSimStore extends PgStore implements SimStore {
  private readonly workspaces = new Set<string>();

  constructor(rpc: Rpc, private readonly sql: Sql) {
    super(rpc);
  }

  async seedAccount(a: EngineAccount): Promise<void> {
    if (!this.workspaces.has(a.workspaceId)) {
      await this.sql(`insert into organizations (id, name) values ($1, 'Sim org') on conflict do nothing`, [SIM_ORG]);
      await this.sql(`insert into workspaces (id, org_id, name, timezone) values ($1, $2, $3, 'UTC') on conflict do nothing`, [a.workspaceId, SIM_ORG, a.workspaceName]);
      this.workspaces.add(a.workspaceId);
    }
    await this.sql(
      `insert into social_accounts (id, workspace_id, platform, platform_account_id, handle, account_type, token_ref, status, token_expires_at, publish_mode)
       values ($1, $2, $3, $7, $4, 'business', case when $8 = 'assisted' then null else 'vault:sim' end, $5, engine_ts($6), $8)`,
      [a.id, a.workspaceId, a.platform, a.handle, a.status, a.tokenExpiresAt, a.id, a.publishMode ?? 'auto'],
    );
  }

  async seedTarget(t: EngineTarget): Promise<void> {
    await this.sql(
      `insert into posts (id, workspace_id, author_kind, base_caption, status, scheduled_at, scheduled_tz)
       values ($1, $2, $3, $4, 'scheduled', engine_ts($5), 'UTC')`,
      [t.postId, t.workspaceId, t.scheduledBy, t.caption, t.scheduledAt],
    );
    await this.sql(
      `insert into post_targets (id, post_id, account_id, status, post_type, media, overrides, disclosure, due_at, scheduled_by, time_sensitive, priority)
       values ($1, $2, $3, $4, $5, $6, $7, $8, engine_ts($9), $10, $11, $12)`,
      [t.id, t.postId, t.accountId, t.status, t.postType, JSON.stringify(t.media), JSON.stringify(t.overrides), JSON.stringify(t.disclosure),
        t.dueAt, t.scheduledBy, t.timeSensitive, t.priority],
    );
  }

  async snapshot(): Promise<StoreSnapshot> {
    const targets = (await this.sql(`select to_jsonb(v) as r from engine_targets v order by v.id`)).map((x) => rowToTarget(x.r as Record<string, unknown>));
    const transitions = (await this.sql(
      `select target_id, from_status, to_status, engine_ms(at) as at, reason, actor_kind from state_transitions order by id`,
    )).map((x) => ({
      targetId: String(x.target_id), from: x.from_status as TargetStatus, to: x.to_status as TargetStatus,
      at: Number(x.at), reason: String(x.reason ?? ''), actor: { kind: x.actor_kind as ActorKind },
    }));
    const alerts = (await this.sql(`select engine_alert_json(a) as r from alerts a order by a.created_at, a.id`)).map((x) => {
      const a = x.r as Alert;
      return { ...a, createdAt: Number(a.createdAt), updatedAt: Number(a.updatedAt), resolvedAt: a.resolvedAt === null ? null : Number(a.resolvedAt), notifiedAt: a.notifiedAt === null ? null : Number(a.notifiedAt) };
    });
    const attempts = (await this.sql(
      `select target_id, generation, idempotency_key, engine_ms(started_at) as started_at, duration_ms, response_body, error_code, error_class from publish_attempts order by id`,
    )).map((x) => ({
      targetId: String(x.target_id), generation: Number(x.generation), idempotencyKey: String(x.idempotency_key),
      startedAt: Number(x.started_at), durationMs: Number(x.duration_ms ?? 0),
      ok: Boolean((x.response_body as { ok?: boolean } | null)?.ok),
      platformPostId: ((x.response_body as { platformPostId?: string } | null)?.platformPostId) ?? null,
      errorCode: (x.error_code as string | null) ?? null, errorClass: (x.error_class as AttemptRecord['errorClass']) ?? null,
    }));
    return { targets, transitions, alerts, attempts };
  }
}
