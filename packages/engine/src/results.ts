// Reading post numbers from the platforms. One run takes the posts whose next read is due (results_due in
// migration 0039), asks each account's connector for their numbers, and saves what came back, each number with
// the platform field it was read from. It only reads: connectors' fetchPostMetrics never posts, and nothing else
// is called. A number the platform did not give is not saved, so nothing shown is estimated.
//
// Rate limits: one account at a time, its posts in small fetchPostMetrics calls (25 on Bluesky, 50 on YouTube, 100 on X, 1 elsewhere), and a run stops when its time is
// up. When a platform says to slow down, that account's remaining posts wait (results_mark with a retry), the
// database holds back every other post on the account until then, and the run moves on.
import { PLATFORM_LABELS, type Connector, type MetricValue, type Platform, type PlatformError } from '@sentstamp/connectors';

export const RESULT_MEASURES = ['likes', 'comments', 'shares', 'views', 'saves', 'reach'] as const;

export interface DueRead { targetId: string; accountId: string; platform: Platform; platformPostId: string }
export interface SavedNumber { metric: string; value: number; field: string }

export interface ResultsStore {
  due(limit: number): Promise<DueRead[]>;
  /** Saves numbers for one post; label names the platform ("Instagram"), field the platform's own field. */
  record(targetId: string, label: string, numbers: SavedNumber[]): Promise<void>;
  mark(targetId: string, outcome: 'read' | 'nothing' | 'failed', errorCode?: string, retrySeconds?: number): Promise<void>;
}

export interface ResultsRunOptions {
  store: ResultsStore;
  connector: (platform: Platform) => Connector | null;
  now?: () => number;
  /** Stop starting new accounts after this long. */
  budgetMs?: number;
  limit?: number;
  onError?: (e: unknown, where: string) => void;
}

export interface ResultsRunSummary { read: number; nothing: number; failed: number; waiting: number; leftForLater: number }

/** Whole, non-negative numbers of a measure Own Your Post shows. Anything else is dropped, never rounded or guessed. */
export function usableNumbers(values: MetricValue[]): SavedNumber[] {
  const out: SavedNumber[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    if (!(RESULT_MEASURES as readonly string[]).includes(v.metric) || seen.has(v.metric)) continue;
    if (typeof v.value !== 'number' || !Number.isInteger(v.value) || v.value < 0 || v.value > 1_000_000_000) continue;
    if (!v.sourceField || v.sourceField.length > 60) continue;
    seen.add(v.metric);
    out.push({ metric: v.metric, value: v.value, field: v.sourceField });
  }
  return out;
}

const DEFAULT_WAIT_S = 3600;
/**
 * Posts per connector call. Bluesky reads 25 in one request. The Meta connectors make one request per post, so
 * they get one post per call: a limit hit on one post never takes back the posts already read.
 */
const batchSize = (p: Platform) => (p === 'bluesky' ? 25 : p === 'youtube' ? 50 : p === 'x' ? 100 : 1);

export async function readResults(o: ResultsRunOptions): Promise<ResultsRunSummary> {
  const now = o.now ?? Date.now;
  const started = now();
  const budget = o.budgetMs ?? 120_000;
  const sum: ResultsRunSummary = { read: 0, nothing: 0, failed: 0, waiting: 0, leftForLater: 0 };
  const due = await o.store.due(o.limit ?? 200);

  const byAccount = new Map<string, DueRead[]>();
  for (const d of due) byAccount.set(d.accountId, [...(byAccount.get(d.accountId) ?? []), d]);

  for (const [accountId, reads] of byAccount) {
    if (now() - started > budget) { sum.leftForLater += reads.length; continue; }
    const platform = reads[0]!.platform;
    const conn = o.connector(platform);
    const label = PLATFORM_LABELS[platform];
    if (!conn) {
      for (const r of reads) { await safe(o, () => o.store.mark(r.targetId, 'failed', `${platform}.not_read`), 'mark'); sum.failed++; }
      continue;
    }
    // A few posts per call, saved as they come back: a limit hit halfway loses nothing already read.
    const size = batchSize(platform);
    for (let i = 0; i < reads.length; i += size) {
      const batch = reads.slice(i, i + size);
      if (i > 0 && now() - started > budget) { sum.leftForLater += reads.length - i; break; }
      let numbers: Record<string, MetricValue[]>;
      try {
        numbers = await conn.fetchPostMetrics({ accountId, accessToken: async () => { throw new Error('not used'); } }, [...new Set(batch.map((r) => r.platformPostId))]);
      } catch (e) {
        const err: PlatformError = conn.classifyError({ thrown: e });
        o.onError?.(e, `${platform} ${err.code}`);
        // A platform that asks us to slow down or is having trouble gets the same posts again after a wait,
        // and the database keeps the whole account waiting till then. Anything else (a dead sign-in, a missing
        // permission) counts as this read; the next scheduled read tries again.
        const wait = err.class === 'retryable' ? Math.ceil((err.retryAfterMs ?? DEFAULT_WAIT_S * 1000) / 1000) : undefined;
        const rest = reads.slice(i);
        for (const r of rest) {
          await safe(o, () => o.store.mark(r.targetId, 'failed', err.code, wait), 'mark');
          if (wait === undefined) sum.failed++; else sum.waiting++;
        }
        break;
      }
      for (const r of batch) {
        const got = usableNumbers(numbers[r.platformPostId] ?? []);
        if (got.length) {
          const saved = await safe(o, () => o.store.record(r.targetId, label, got), 'record');
          if (!saved) { sum.failed++; continue; }
        }
        await safe(o, () => o.store.mark(r.targetId, got.length ? 'read' : 'nothing'), 'mark');
        if (got.length) sum.read++; else sum.nothing++;
      }
    }
  }
  return sum;
}

async function safe(o: ResultsRunOptions, fn: () => Promise<void>, where: string): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    o.onError?.(e, where);
    return false;
  }
}

/** The store over Supabase RPCs (migration 0039). */
export function supabaseResultsStore(rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>): ResultsStore {
  const call = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.code ?? error.message ?? 'error'}`);
    return data;
  };
  return {
    due: async (limit) => ((await call('results_due', { p_limit: limit })) as { target_id: string; account_id: string; platform: Platform; platform_post_id: string }[] | null ?? [])
      .map((r) => ({ targetId: r.target_id, accountId: r.account_id, platform: r.platform, platformPostId: r.platform_post_id })),
    record: async (targetId, label, numbers) => { await call('results_record', { p_target_id: targetId, p_label: label, p_metrics: numbers }); },
    mark: async (targetId, outcome, errorCode, retrySeconds) => {
      await call('results_mark', { p_target_id: targetId, p_outcome: outcome, p_error_code: errorCode ?? null, p_retry_seconds: retrySeconds ?? null });
    },
  };
}
