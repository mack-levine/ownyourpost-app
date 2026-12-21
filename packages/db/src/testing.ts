// Test harness: an in-memory Postgres (PGlite) with the Supabase shim and every migration applied.
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { MIGRATIONS_DIR } from './index.ts';

const SHIM = new URL('./shim.sql', import.meta.url);

export type TestDb = PGlite;
export type Tx = Transaction;

/** `before`: apply only the migrations whose file name sorts before it (e.g. '0072' for the database as it was before 0072). */
export async function createTestDb(opts: { before?: string } = {}): Promise<TestDb> {
  const db = new PGlite();
  await db.exec(readFileSync(SHIM, 'utf8'));
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && (opts.before === undefined || f < opts.before))
    .sort();
  for (const f of files) {
    try {
      await db.exec(readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
    } catch (e) {
      throw new Error(`migration ${f} failed: ${(e as Error).message}`, { cause: e });
    }
  }
  return db;
}

// Runs fn in a transaction as `role` with JWT claims set; SET LOCAL resets at commit or rollback.
async function asRole<T>(db: TestDb, role: string, sub: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const claims = JSON.stringify(sub ? { sub, role } : { role });
    await tx.query(
      `select set_config('request.jwt.claims', $1, true),
              set_config('request.jwt.claim.sub', $2, true),
              set_config('request.jwt.claim.role', $3, true)`,
      [claims, sub ?? '', role],
    );
    await tx.exec(`set local role ${role}`);
    return fn(tx);
  });
}

export const asUser = <T>(db: TestDb, userId: string, fn: (tx: Tx) => Promise<T>) =>
  asRole(db, 'authenticated', userId, fn);

export const asAnon = <T>(db: TestDb, fn: (tx: Tx) => Promise<T>) => asRole(db, 'anon', null, fn);

export const asService = <T>(db: TestDb, fn: (tx: Tx) => Promise<T>) => asRole(db, 'service_role', null, fn);
