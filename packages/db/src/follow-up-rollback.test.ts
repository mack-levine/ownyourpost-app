// supabase/rollbacks/0072_follow_up_reply_down.sql takes 0072 out again: the database ends up as it was before 0072.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const DOWN = new URL('../../../supabase/rollbacks/0072_follow_up_reply_down.sql', import.meta.url);

/** Every function and table in public, with each function's full definition, so any difference shows. */
async function shape(db: TestDb) {
  return asService(db, async (tx) => (await tx.query<{ functions: string; tables: string }>(`
    select
      (select string_agg(p.proname || ' ' || coalesce(p.proacl::text, '') || ': ' || pg_get_functiondef(p.oid), E'\\n' order by p.proname, pg_get_function_identity_arguments(p.oid))
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f') as functions,
      (select string_agg(c.relname, ',' order by c.relname)
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r') as tables`)).rows[0]!);
}

describe('0072 rollback', () => {
  it('leaves every table and function exactly as before 0072, and can run twice', async () => {
    const before = await createTestDb({ before: '0072' });
    // Up to and including 0072, so later migrations don't count as something 0072 left behind.
    const after = await createTestDb({ before: '0073' });
    try {
      await asService(after, (tx) => tx.query(`insert into engine_config (key, value) values ('follow_up.enabled', 'on')`));
      const down = readFileSync(DOWN, 'utf8');
      await after.exec(down);
      await after.exec(down);
      const [a, b] = [await shape(before), await shape(after)];
      expect(b.tables).toBe(a.tables);
      expect(b.tables).not.toMatch(/follow_up/);
      expect(b.functions).not.toMatch(/follow_up/);
      expect(b.functions).toBe(a.functions);
      expect(await asService(after, async (tx) => (await tx.query(`select * from engine_config where key = 'follow_up.enabled'`)).rows)).toEqual([]);
      expect(await asService(after, async (tx) => (await tx.query<{ n: boolean }>(`select engine_sweep_needed() as n`)).rows)).toHaveLength(1);
    } finally {
      await before.close();
      await after.close();
    }
    // Builds two whole databases, so give it room on a busy machine.
  }, 120_000);
});
