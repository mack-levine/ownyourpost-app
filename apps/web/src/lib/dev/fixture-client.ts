// Practice mode for building screens on a developer's own computer (README, "Practice mode").
// It stands in for the database with made-up businesses and posts, so every page can be opened and
// clicked through without a sign-in and without touching real data. Nothing here runs in production:
// `practiceMode()` is true only under `next dev` with SENTSTAMP_FIXTURES=1.
import { fixtureRpc, fixtureTables, FIXTURE_USER } from './fixtures';

export const practiceMode = () => process.env.NODE_ENV === 'development' && process.env.SENTSTAMP_FIXTURES === '1';

type Row = Record<string, unknown>;
interface Result { data: unknown; error: null; count: number | null }

// Enough of the query builder for the app's own queries: filters on a row's own columns, ordering,
// limits and single-row reads. Filters on a joined table ("posts.workspace_id") are ignored, because
// practice rows already carry their joins.
class Query implements PromiseLike<Result> {
  private rows: Row[];
  private one: 'many' | 'maybe' | 'single' = 'many';
  private write = false;
  constructor(rows: Row[]) { this.rows = [...rows]; }

  select() { return this; }
  private where(col: string, keep: (v: unknown) => boolean) {
    if (!col.includes('.') && !this.write) this.rows = this.rows.filter((r) => keep(r[col]));
    return this;
  }
  eq(col: string, v: unknown) { return this.where(col, (x) => x === v); }
  neq(col: string, v: unknown) { return this.where(col, (x) => x !== v); }
  in(col: string, vs: unknown[]) { return this.where(col, (x) => vs.includes(x)); }
  is(col: string, v: unknown) { return this.where(col, (x) => (x ?? null) === v); }
  not(col: string, op: string, v: unknown) { return op === 'is' ? this.where(col, (x) => (x ?? null) !== v) : this; }
  gte(col: string, v: string) { return this.where(col, (x) => typeof x === 'string' && x >= v); }
  lte(col: string, v: string) { return this.where(col, (x) => typeof x === 'string' && x <= v); }
  gt(col: string, v: string) { return this.where(col, (x) => typeof x === 'string' && x > v); }
  lt(col: string, v: string) { return this.where(col, (x) => typeof x === 'string' && x < v); }
  ilike(col: string, pattern: string) {
    const needle = pattern.replace(/%/g, '').toLowerCase();
    return this.where(col, (x) => typeof x === 'string' && x.toLowerCase().includes(needle));
  }
  or() { return this; }
  order(col: string, opts?: { ascending?: boolean }) {
    const dir = opts?.ascending === false ? -1 : 1;
    this.rows.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * dir);
    return this;
  }
  limit(n: number) { this.rows = this.rows.slice(0, n); return this; }
  range(from: number, to: number) { this.rows = this.rows.slice(from, to + 1); return this; }
  maybeSingle() { this.one = 'maybe'; return this; }
  single() { this.one = 'single'; return this; }
  insert() { this.write = true; return this; }
  update() { this.write = true; return this; }
  upsert() { this.write = true; return this; }
  delete() { this.write = true; return this; }

  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    const data = this.write ? null : this.one === 'many' ? this.rows : this.rows[0] ?? null;
    return Promise.resolve({ data, error: null, count: this.write ? null : this.rows.length } as Result).then(ok, bad);
  }
}

const picture = (key: string) => fixtureTables().media_assets?.find((m) => m.r2_key === key)?.preview as string | undefined;

export function fixtureClient() {
  const bucket = {
    createSignedUrls: async (keys: string[]) => ({ data: keys.map((path) => ({ path, signedUrl: picture(path) ?? '' })), error: null }),
    createSignedUrl: async (key: string) => ({ data: { signedUrl: picture(key) ?? '' }, error: null }),
    remove: async () => ({ data: [], error: null }),
  };
  return {
    from: (table: string) => new Query((fixtureTables()[table] ?? []) as Row[]),
    rpc: (name: string, args?: Record<string, unknown>) => Promise.resolve({ data: fixtureRpc(name, args ?? {}), error: null }),
    auth: {
      getUser: async () => ({ data: { user: FIXTURE_USER }, error: null }),
      signOut: async () => ({ error: null }),
    },
    storage: { from: () => bucket },
  };
}
