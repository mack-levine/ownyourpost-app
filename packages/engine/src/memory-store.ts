// In-memory EngineStore with the same compare-and-set semantics as the SQL functions.
// Used by unit tests and the chaos simulation. Every method yields once so concurrent callers interleave.
import { takeAll, type BucketRule, type BucketState } from './limiter';
import { assertTransition, type TargetStatus } from './states';
import type {
  Actor, Alert, AlertInput, AttemptRecord, EngineAccount, EngineStore, EngineTarget, Expect, SentWords, TargetFilter, TargetPatch, ThreadPart,
} from './types';

export interface TransitionLog {
  targetId: string;
  from: TargetStatus;
  to: TargetStatus;
  at: number;
  reason: string;
  actor: Actor;
}

export interface StoreSnapshot {
  targets: EngineTarget[];
  transitions: TransitionLog[];
  alerts: Alert[];
  attempts: AttemptRecord[];
}

/** An EngineStore the tests and the simulation can seed and inspect. */
export interface SimStore extends EngineStore {
  seedAccount(a: EngineAccount): Promise<void>;
  seedTarget(t: EngineTarget): Promise<void>;
  snapshot(): Promise<StoreSnapshot>;
}

const tick = () => new Promise<void>((r) => setImmediate(r));
const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements SimStore {
  readonly targets = new Map<string, EngineTarget>();
  readonly accounts = new Map<string, EngineAccount>();
  readonly transitions: TransitionLog[] = [];
  readonly attempts: AttemptRecord[] = [];
  readonly alerts: Alert[] = [];
  private readonly buckets = new Map<string, BucketState>();
  private alertSeq = 0;

  constructor(private readonly clock: () => number) {}

  // ----- setup and inspection (tests, simulation) -----

  async seedAccount(a: EngineAccount): Promise<void> { this.accounts.set(a.id, clone(a)); }
  async seedTarget(t: EngineTarget): Promise<void> { this.targets.set(t.id, clone(t)); }

  async snapshot(): Promise<StoreSnapshot> {
    return clone({ targets: [...this.targets.values()], transitions: this.transitions, alerts: this.alerts, attempts: this.attempts });
  }

  // ----- EngineStore -----

  async now(): Promise<number> {
    await tick();
    return this.clock();
  }

  async getTarget(id: string): Promise<EngineTarget | null> {
    await tick();
    const t = this.targets.get(id);
    return t ? clone(t) : null;
  }

  async getAccount(id: string): Promise<EngineAccount | null> {
    await tick();
    const a = this.accounts.get(id);
    return a ? clone(a) : null;
  }

  async listTargets(f: TargetFilter): Promise<EngineTarget[]> {
    await tick();
    const out = [...this.targets.values()].filter((t) =>
      (!f.statuses || f.statuses.includes(t.status)) &&
      (f.accountId === undefined || t.accountId === f.accountId) &&
      (f.dueBefore === undefined || t.dueAt <= f.dueBefore) &&
      (f.leaseExpiredBefore === undefined || (t.leaseUntil !== null && t.leaseUntil < f.leaseExpiredBefore)) &&
      (f.checkDueBefore === undefined || (t.nextCheckAt !== null && t.nextCheckAt <= f.checkDueBefore)) &&
      (!f.unalerted || t.alertedAt === null),
    ).sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
    return clone(f.limit ? out.slice(0, f.limit) : out);
  }

  async update(id: string, expect: Expect, to: TargetStatus | null, patch: TargetPatch, reason: string, actor: Actor): Promise<EngineTarget | null> {
    await tick();
    const t = this.targets.get(id);
    if (!t || !matches(t, expect)) return null;
    if (to !== null && to !== t.status) {
      assertTransition(t.status, to);
      this.transitions.push({ targetId: id, from: t.status, to, at: this.clock(), reason, actor });
      t.status = to;
    }
    Object.assign(t, clone(patch));
    return clone(t);
  }

  async claim(id: string, generation: number, claimToken: string, leaseMs: number): Promise<EngineTarget | null> {
    await tick();
    const t = this.targets.get(id);
    const now = this.clock();
    if (!t || t.status !== 'scheduled' || t.generation !== generation || t.dueAt > now) return null;
    this.transitions.push({ targetId: id, from: 'scheduled', to: 'publishing', at: now, reason: 'publish job started', actor: { kind: 'system' } });
    Object.assign(t, {
      status: 'publishing', claimToken, leaseUntil: now + leaseMs, attemptCount: t.attemptCount + 1,
      attemptStartedAt: now, firstAttemptAt: t.firstAttemptAt ?? now,
    } satisfies Partial<EngineTarget>);
    return clone(t);
  }

  async recordAttempt(a: AttemptRecord): Promise<void> {
    await tick();
    this.attempts.push(clone(a));
  }

  async saveThreadProgress(id: string, generation: number, posted: ThreadPart[]): Promise<boolean> {
    await tick();
    const t = this.targets.get(id);
    if (!t || t.generation !== generation || (t.status !== 'publishing' && t.status !== 'outcome_unknown')) return false;
    t.overrides = { ...t.overrides, threadPosted: clone(posted) };
    return true;
  }

  async saveSentWords(id: string, generation: number, words: SentWords): Promise<boolean> {
    await tick();
    const t = this.targets.get(id);
    if (!t || t.generation !== generation || t.status !== 'publishing') return false;
    t.overrides = { ...t.overrides, sentWords: clone(words) };
    return true;
  }

  async setAccountStatus(accountId: string, status: EngineAccount['status']): Promise<void> {
    await tick();
    const a = this.accounts.get(accountId);
    if (a) a.status = status;
  }

  async takeTokens(rules: BucketRule[]): Promise<{ ok: true } | { ok: false; waitMs: number }> {
    await tick();
    const r = takeAll(this.buckets, rules, this.clock());
    if (!r.ok) return r;
    for (const [k, s] of r.states) this.buckets.set(k, s);
    return { ok: true };
  }

  async openAlert(a: AlertInput): Promise<{ alert: Alert; created: boolean }> {
    await tick();
    const now = this.clock();
    const open = this.alerts.find((x) => x.dedupeKey === a.dedupeKey && x.resolvedAt === null);
    if (open) {
      Object.assign(open, { message: a.message, action: a.action, severity: a.severity, code: a.code, updatedAt: now });
      return { alert: clone(open), created: false };
    }
    const alert: Alert = { ...clone(a), id: `alert_${++this.alertSeq}`, createdAt: now, updatedAt: now, resolvedAt: null, notifiedAt: null };
    this.alerts.push(alert);
    return { alert: clone(alert), created: true };
  }

  async markNotified(alertId: string): Promise<void> {
    await tick();
    const a = this.alerts.find((x) => x.id === alertId);
    if (a && a.notifiedAt === null) a.notifiedAt = this.clock();
  }

  async resolveAlerts(m: { targetId?: string; accountId?: string; dedupeKey?: string }): Promise<number> {
    await tick();
    let n = 0;
    for (const a of this.alerts) {
      if (a.resolvedAt !== null) continue;
      if (m.targetId !== undefined && a.targetId !== m.targetId) continue;
      if (m.accountId !== undefined && a.accountId !== m.accountId) continue;
      if (m.dedupeKey !== undefined && a.dedupeKey !== m.dedupeKey) continue;
      a.resolvedAt = this.clock();
      n++;
    }
    return n;
  }

  async listOpenAlerts(workspaceId?: string): Promise<Alert[]> {
    await tick();
    return clone(this.alerts.filter((a) => a.resolvedAt === null && (workspaceId === undefined || a.workspaceId === workspaceId)));
  }
}

function matches(t: EngineTarget, e: Expect): boolean {
  if (t.status !== e.status) return false;
  if (e.claimToken !== undefined && t.claimToken !== e.claimToken) return false;
  if (e.generation !== undefined && t.generation !== e.generation) return false;
  return true;
}
