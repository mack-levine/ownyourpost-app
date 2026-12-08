// Small pieces every Meta connector uses the same way.
import type { PlatformError } from '../types';
import { classifyMetaError, type MetaWho } from './errors';
import { GraphError } from './graph';

/** overrides.altText: one string for the first photo, or one string per photo (the same rule as Bluesky). Blank means none. */
export function altTexts(v: unknown, n: number): (string | undefined)[] {
  const list: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
  return Array.from({ length: n }, (_, i) => {
    const a = list[i];
    return typeof a === 'string' && a.trim() ? a : undefined;
  });
}

export function classifyRawMeta(raw: { status?: number; body?: unknown; thrown?: unknown }, who: MetaWho, now: number): PlatformError {
  if (raw.thrown !== undefined) return classifyMetaError(raw.thrown, 'publish', who, now);
  const b = ((raw.body as { error?: unknown } | undefined)?.error ?? {}) as { code?: unknown; error_subcode?: unknown; type?: unknown; message?: unknown };
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  return classifyMetaError(
    new GraphError(raw.status ?? 0, num(b.code), num(b.error_subcode), typeof b.type === 'string' ? b.type : 'HttpError', typeof b.message === 'string' ? b.message : '', false, new Headers()),
    'prepare', who, now);
}

/** Meta's "there is no such object" answer. */
export const isMissing = (e: unknown): boolean => e instanceof GraphError && (e.status === 404 || (e.code === 100 && e.subcode === 33));

/** Meta wraps some answers in {"data": [ ... ]}; this takes either shape. */
export function firstOf<T>(v: unknown): T {
  const d = (v as { data?: unknown } | null | undefined)?.data;
  return (Array.isArray(d) ? d[0] : v) as T;
}

/** A whole number a platform gave as a count, or undefined. Never guesses: a missing or odd value stays missing. */
export function count(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/**
 * The values in a Meta insights answer, by metric name: {"data":[{"name","values":[{"value":N}]}]}, or
 * total_value.value where Meta answers that way. Metrics that come back without a whole number are left out.
 */
export function insightValues(body: unknown): Map<string, number> {
  const out = new Map<string, number>();
  const data = (body as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(data)) return out;
  for (const row of data as { name?: unknown; values?: unknown; total_value?: { value?: unknown } }[]) {
    if (typeof row?.name !== 'string') continue;
    const first = Array.isArray(row.values) ? (row.values[0] as { value?: unknown } | undefined)?.value : undefined;
    const v = count(first) ?? count(row.total_value?.value);
    if (v !== undefined) out.set(row.name, v);
  }
  return out;
}

/** The sum of several platform counts, only when every one of them came back. */
export function sumOf(values: Map<string, number>, names: string[]): number | null {
  let total = 0;
  for (const n of names) {
    const v = values.get(n);
    if (v === undefined) return null;
    total += v;
  }
  return total;
}

/** Meta refused the call for want of a permission the sign-in did not include. */
export const isPermissionRefusal = (e: unknown): boolean =>
  e instanceof GraphError && e.code !== null && (e.code === 10 || (e.code >= 200 && e.code <= 299));

/** Meta refused what was asked for (an unknown metric or field, or a post it has no numbers for). */
export const isBadRequest = (e: unknown): boolean => e instanceof GraphError && e.code === 100 && !isMissing(e);
