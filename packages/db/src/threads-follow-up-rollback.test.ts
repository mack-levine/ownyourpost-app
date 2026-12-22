// supabase/rollbacks/0073_threads_follow_up_down.sql takes 0073 out again: every function is as it was before 0073,
// a Threads reply still waiting for a retry is closed (the 0072 claim doesn't check the platform), and the start time
// is kept so running 0073 again doesn't move it.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const DOWN = new URL('../../../supabase/rollbacks/0073_threads_follow_up_down.sql', import.meta.url);
const UP = new URL('../../../supabase/migrations/0073_threads_follow_up.sql', import.meta.url);

async function q<T = Record<string, unknown>>(db: TestDb, sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
/** Every function in public with its full definition, so any difference shows. */
const functions = async (db: TestDb) => (await q<{ f: string }>(db, `
  select string_agg(p.proname || ' ' || coalesce(p.proacl::text, '') || ': ' || pg_get_functiondef(p.oid), E'\\n' order by p.proname, pg_get_function_identity_arguments(p.oid)) as f
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`))[0]!.f;

describe('0073 rollback', () => {
  it('puts every function back, closes waiting Threads retries, keeps the start time, and can run twice', async () => {
    const before = await createTestDb({ before: '0073' });
    // Up to and including 0073, so later migrations don't count as something 0073 left behind.
    const after = await createTestDb({ before: '0074' });
    try {
      expect(await q(after, `select follow_up_platforms() as p`)).toEqual([{ p: ['x', 'bluesky', 'mastodon', 'threads'] }]);
      const since = (await q<{ value: string }>(after, `select value from engine_config where key = 'follow_up.since.threads'`))[0]!.value;

      // A Threads reply waiting for a retry, and a Bluesky one that must be left alone.
      const org = (await q<{ id: string }>(after, `insert into organizations (name) values ('O') returning id`))[0]!.id;
      const ws = (await q<{ id: string }>(after, `insert into workspaces (org_id, name, timezone) values ($1, 'W', 'UTC') returning id`, [org]))[0]!.id;
      const post = (await q<{ id: string }>(after, `insert into posts (workspace_id, author_kind, author_id, base_caption) values ($1, 'user', $2, 'Hi') returning id`, [ws, randomUUID()]))[0]!.id;
      const sends: Record<string, string> = {};
      for (const platform of ['threads', 'bluesky', 'threads-sending']) {
        const acct = (await q<{ id: string }>(after, `insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref)
          values ($1, $2::platform, $3, 'h', 'business', 'vault:t') returning id`, [ws, platform.replace('-sending', ''), randomUUID()]))[0]!.id;
        const t = (await q<{ id: string }>(after, `insert into post_targets (post_id, account_id, status, post_type, platform_post_id, published_at, confirmation)
          values ($1, $2, 'published', 'text', 'p1', now(), 'read_back') returning id`, [post, acct]))[0]!.id;
        await q(after, `insert into follow_up_sends (target_id, post_id, workspace_id, status, first_due_at, due_at, lease_until)
          values ($1, $2, $3, $4, now(), now(), now() + interval '2 minutes')`, [t, post, ws, platform.endsWith('-sending') ? 'sending' : 'waiting']);
        sends[platform] = t;
      }

      const down = readFileSync(DOWN, 'utf8');
      await after.exec(down);
      await after.exec(down);
      expect(await functions(after)).toBe(await functions(before));
      const status = async (t: string) => (await q<{ status: string; error: string | null }>(after, `select status, error from follow_up_sends where target_id = $1`, [t]))[0]!;
      expect(await status(sends.threads!)).toEqual({ status: 'failed', error: expect.stringMatching(/Threads replies were turned off/) });
      expect((await status(sends.bluesky!)).status).toBe('waiting');
      // One being sent when replies were turned off is "check it", and its run's late answer can't put it back to waiting.
      expect((await status(sends['threads-sending']!)).status).toBe('unknown');
      expect(await q(after, `select follow_up_finish($1, 'waiting', '[]'::jsonb, null, 'slow down', now(), false) as ok`, [sends['threads-sending']])).toEqual([{ ok: false }]);
      expect((await status(sends['threads-sending']!)).status).toBe('unknown');
      expect(await q(after, `select value from engine_config where key = 'follow_up.since.threads'`)).toEqual([{ value: since }]);

      // Running 0073 again keeps the first start time.
      await after.exec(readFileSync(UP, 'utf8'));
      expect(await q(after, `select value from engine_config where key = 'follow_up.since.threads'`)).toEqual([{ value: since }]);
    } finally {
      await before.close();
      await after.close();
    }
  }, 120_000);
});
