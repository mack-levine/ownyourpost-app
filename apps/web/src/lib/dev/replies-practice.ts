// Practice mode for Own Your Replies: a real Postgres (PGlite, in this process) with every migration, so the Replies
// screens run the same database functions they run in production. The rest of practice mode is made-up rows that
// never change (fixtures.ts); Replies needs writes that stick, so it gets this instead.
//
// Seeded once from the practice businesses, accounts and posts (same ids). Kept on disk at apps/web/.practice/replies
// so a restart keeps the connection and offers; `npm run practice:reset -w @sentstamp/web` deletes it.
// Only ever loaded in practice mode (lib/replies/store.ts): never in production.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fixtureTables, FIXTURE_USER } from './fixtures';

type Row = Record<string, unknown>;
interface Pg {
  exec(sql: string): Promise<unknown>;
  query<R = Row>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

const ROOT = path.resolve(process.cwd(), '../..');
export const PRACTICE_DIR = path.join(process.cwd(), '.practice', 'replies');

const g = globalThis as unknown as { __repliesPractice?: Promise<Pg> };

async function open(): Promise<Pg> {
  // A runtime import, so the production build never bundles PGlite (a development dependency). The name sits in a
  // variable so the type check doesn't need it installed either (Vercel's build has no dev dependencies).
  const pglite = '@electric-sql/pglite';
  const { PGlite } = (await import(/* webpackIgnore: true */ pglite)) as { PGlite: new (dir?: string) => Pg };
  const fresh = !existsSync(path.join(PRACTICE_DIR, 'PG_VERSION'));
  mkdirSync(PRACTICE_DIR, { recursive: true });
  const db = new PGlite(PRACTICE_DIR);
  if (fresh) {
    await db.exec(readFileSync(path.join(ROOT, 'packages/db/src/shim.sql'), 'utf8'));
    const dir = path.join(ROOT, 'supabase/migrations');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(path.join(dir, f), 'utf8'));
    await seed(db);
  }
  return db;
}

async function seed(db: Pg) {
  const t = fixtureTables();
  const q = (sql: string, p: unknown[]) => db.query(sql, p);
  await q('insert into auth.users (id, email) values ($1, $2)', [FIXTURE_USER.id, FIXTURE_USER.email]);
  const orgs = [...new Set(t.workspaces!.map((w) => w.org_id as string))];
  for (const o of orgs) await q('insert into organizations (id, name) values ($1, $2)', [o, 'Practice']);
  for (const w of t.workspaces!) {
    await q('insert into workspaces (id, org_id, name, timezone) values ($1, $2, $3, $4)', [w.id, w.org_id, w.name, w.timezone]);
    await q(`insert into memberships (user_id, workspace_id, role) values ($1, $2, 'owner')`, [FIXTURE_USER.id, w.id]);
  }
  // Only what Replies looks at: Instagram and Facebook accounts, and their posts' destinations.
  const accounts = t.social_accounts!.filter((a) => ['instagram', 'facebook_page'].includes(a.platform as string));
  for (const a of accounts) {
    const auto = a.publish_mode === 'auto';
    await q(`insert into social_accounts (id, workspace_id, platform, platform_account_id, handle, account_type, publish_mode, token_ref) values ($1, $2, $3, $4, $5, 'business', $6, $7)`,
      [a.id, a.workspace_id, a.platform, `practice-${String(a.id).slice(-4)}`, a.handle, auto ? 'auto' : 'assisted', auto ? 'account_secrets:practice' : null]);
  }
  const ids = new Set(accounts.map((a) => a.id));
  for (const p of t.posts!) {
    const targets = (p.post_targets as Row[]).filter((x) => ids.has(x.account_id));
    if (!targets.length) continue;
    await q(`insert into posts (id, workspace_id, author_kind, author_id, base_caption, scheduled_at) values ($1, $2, 'user', $3, $4, $5)`,
      [p.id, p.workspace_id, FIXTURE_USER.id, p.base_caption, p.scheduled_at]);
    for (const x of targets) {
      await q(`insert into post_targets (id, post_id, account_id, status, post_type, platform_post_id) values ($1, $2, $3, $4, $5, $6)`,
        [x.id, p.id, x.account_id, x.status, x.post_type, x.status === 'published' ? `practice-media-${String(x.id).slice(-6)}` : null]);
    }
  }
}

export function practiceDb(): Promise<Pg> {
  g.__repliesPractice ??= open().catch((e) => { g.__repliesPractice = undefined; throw e; });
  return g.__repliesPractice;
}
