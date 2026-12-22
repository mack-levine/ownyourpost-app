// supabase/rollbacks/0073_threads_follow_up_down.sql takes 0073 out again: the database ends up as it was before 0073.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const DOWN = new URL('../../../supabase/rollbacks/0073_threads_follow_up_down.sql', import.meta.url);

/** Every function in public with its full definition, and the engine_config keys, so any difference shows. */
async function shape(db: TestDb) {
  return asService(db, async (tx) => (await tx.query<{ functions: string; config: string | null }>(`
    select
      (select string_agg(p.proname || ' ' || coalesce(p.proacl::text, '') || ': ' || pg_get_functiondef(p.oid), E'\\n' order by p.proname, pg_get_function_identity_arguments(p.oid))
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f') as functions,
      (select string_agg(key, ',' order by key) from engine_config) as config`)).rows[0]!);
}

describe('0073 rollback', () => {
  it('leaves every function and config key exactly as before 0073, and can run twice', async () => {
    const before = await createTestDb({ before: '0073' });
    // Up to and including 0073, so later migrations don't count as something 0073 left behind.
    const after = await createTestDb({ before: '0074' });
    try {
      expect(await asService(after, async (tx) => (await tx.query(`select follow_up_platforms() as p`)).rows)).toEqual([{ p: ['x', 'bluesky', 'mastodon', 'threads'] }]);
      const down = readFileSync(DOWN, 'utf8');
      await after.exec(down);
      await after.exec(down);
      const [a, b] = [await shape(before), await shape(after)];
      expect(b.functions).not.toMatch(/follow_up_platform_since/);
      expect(b.functions).toBe(a.functions);
      expect(b.config).toBe(a.config);
    } finally {
      await before.close();
      await after.close();
    }
  }, 120_000);
});
