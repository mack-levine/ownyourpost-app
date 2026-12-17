// Migration 0039: which posts are due a read of their numbers, how the numbers are saved with the platform
// field each came from, and the reading run's own lock.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let post: string;
let assisted: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

async function account(platform: string, mode = 'auto', status = 'active') {
  return (await svc<{ id: string }>(
    `insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode, status)
     values ($1::uuid, $2::platform, $3, 'zip', 'business', $4, $5, $6::account_status) returning id`,
    [ws, platform, randomUUID(), mode === 'auto' ? 'vault:test' : null, mode, status]))[0]!.id;
}
async function sent(accountId: string, hoursAgo: number, extra: { postId?: string; platformPostId?: string | null; confirmation?: string | null } = {}) {
  const p = extra.postId ?? (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Words', null, 'America/New_York', $3::jsonb, '{}'::uuid[], true) as id`,
    [OWNER, ws, JSON.stringify([{ accountId: assisted }])]))[0]!.id;
  return (await svc<{ id: string }>(
    `insert into post_targets (post_id, account_id, status, post_type, platform_post_id, published_at, confirmation)
     values ($1::uuid, $2::uuid, 'published', 'text', $3, $4::timestamptz, $5) returning id`,
    [p, accountId, extra.platformPostId === undefined ? `p-${randomUUID()}` : extra.platformPostId, ago(hoursAgo), extra.confirmation === undefined ? 'read_back' : extra.confirmation]))[0]!.id;
}
const due = async () => (await svc<{ target_id: string }>(`select target_id from results_due(500)`)).map((r) => r.target_id);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  assisted = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Words', null, 'America/New_York', $3::jsonb, '{}'::uuid[], true) as id`,
    [OWNER, ws, JSON.stringify([{ accountId: assisted }])]))[0]!.id;
});
afterAll(async () => db.close());

describe('results_due', () => {
  it('lists posts Own Your Post sent itself on the four platforms once an hour has passed, and nothing else', async () => {
    const ig = await account('instagram');
    const fresh = await sent(ig, 0.5);
    const hourOld = await sent(ig, 2);
    const tiktok = await sent(await account('tiktok'), 2);
    const byHand = await sent(await account('bluesky', 'assisted'), 2, { confirmation: 'owner_marked' });
    const reconnect = await sent(await account('threads', 'auto', 'needs_reauth'), 2);
    const container = await sent(ig, 2, { platformPostId: 'container:c1' });
    const old = await sent(ig, 24 * 92);
    const switched = await sent(await account('bluesky', 'assisted'), 2); // sent by Own Your Post, account later switched to by hand
    const list = await due();
    expect(list).toContain(hourOld);
    expect(list).toContain(switched);
    for (const t of [fresh, tiktok, byHand, reconnect, container, old]) expect(list).not.toContain(t);
  });

  it('follows the schedule: read at 1 h is not due again until 6 h; a read 3 days late counts for every point before it', async () => {
    const fb = await account('facebook_page');
    const t = await sent(fb, 3, { postId: post });
    expect(await due()).toContain(t);
    await svc(`select results_mark($1::uuid, 'read')`, [t]);
    expect(await due()).not.toContain(t);
    await svc(`update result_reads set read_at = $2::timestamptz where target_id = $1::uuid`, [t, ago(2)]); // read at the 1 h point
    await svc(`update post_targets set published_at = $2::timestamptz where id = $1::uuid`, [t, ago(7)]);    // now past 6 h
    expect(await due()).toContain(t);
  });

  it('reads X only twice, at 1 day and 7 days, because X charges for each read (0069)', async () => {
    const x = await account('x');
    const hourOld = await sent(x, 2, { confirmation: 'accepted_only', platformPostId: '1800000000000000001' });
    const dayOld = await sent(x, 25, { confirmation: 'accepted_only', platformPostId: '1800000000000000002' });
    const byHand = await sent(x, 25, { confirmation: 'owner_marked', platformPostId: '1800000000000000003' });
    let list = await due();
    expect(list).not.toContain(hourOld); // the 1 h, 6 h and other free-platform points do not apply to X
    expect(list).toContain(dayOld);
    expect(list).not.toContain(byHand);
    await svc(`select results_mark($1::uuid, 'read')`, [dayOld]);
    const at = async (postHoursAgo: number, readHoursAgo: number) => {
      await svc(`update post_targets set published_at = $2::timestamptz where id = $1::uuid`, [dayOld, ago(postHoursAgo)]);
      await svc(`update result_reads set read_at = $2::timestamptz where target_id = $1::uuid`, [dayOld, ago(readHoursAgo)]);
    };
    await at(24 * 3 + 1, 24 * 2); // read at day 1, now 3 days old
    expect(await due()).not.toContain(dayOld); // no X read between day 1 and day 7
    await at(24 * 7 + 1, 24 * 6); // read at day 1, now 7 days old
    expect(await due()).toContain(dayOld);
    await at(24 * 40, 24 * 33); // read at day 7, now 40 days old
    list = await due();
    expect(list).not.toContain(dayOld); // no 30-day or weekly reads on X
  });

  it('waits out a rate limit, for every post on the account, before trying again', async () => {
    const th = await account('threads');
    const t = await sent(th, 2);
    const sibling = await sent(th, 2);
    await svc(`select results_mark($1::uuid, 'failed', 'threads.rate_limited', 3600)`, [t]);
    expect(await due()).not.toContain(t);
    expect(await due()).not.toContain(sibling); // the whole account waits
    await svc(`update result_reads set retry_at = now() - interval '1 minute' where target_id = $1::uuid`, [t]);
    expect(await due()).toContain(t);
    expect(await due()).toContain(sibling);
    await svc(`select results_mark($1::uuid, 'failed', 'threads.permission_missing')`, [t]);
    expect(await due()).not.toContain(t);
    expect((await svc<{ outcome: string; error_code: string }>(`select outcome, error_code from result_reads where target_id = $1::uuid`, [t]))[0])
      .toEqual({ outcome: 'failed', error_code: 'threads.permission_missing' });
  });
});

describe('results_record', () => {
  it('saves each number with the platform field it came from', async () => {
    const t = await sent(await account('instagram'), 2);
    const n = await svc<{ n: number }>(`select results_record($1::uuid, 'Instagram', $2::jsonb) as n`, [t, JSON.stringify([
      { metric: 'likes', value: 40, field: 'likes' }, { metric: 'shares', value: 5, field: 'shares+reposts' }, { metric: 'reach', value: 610, field: 'reach' },
    ])]);
    expect(n[0]!.n).toBe(3);
    const rows = await svc<{ metric: string; value: string; source_field: string }>(
      `select metric, value::text, source_field from metrics_snapshots where target_id = $1::uuid order by metric`, [t]);
    expect(rows).toEqual([
      { metric: 'likes', value: '40', source_field: 'Instagram: likes' },
      { metric: 'reach', value: '610', source_field: 'Instagram: reach' },
      { metric: 'shares', value: '5', source_field: 'Instagram: shares+reposts' },
    ]);
  });

  it('refuses unknown measures, numbers that are not whole and positive, a missing field and a post that did not go out', async () => {
    const t = await sent(await account('bluesky'), 2);
    const rec = (m: unknown, target = t) => svc(`select results_record($1::uuid, 'Bluesky', $2::jsonb)`, [target, JSON.stringify(m)]);
    await expect(rec([{ metric: 'followers', value: 1, field: 'followersCount' }])).rejects.toThrow('bad_metric');
    await expect(rec([{ metric: 'likes', value: 1.5, field: 'likeCount' }])).rejects.toThrow('bad_number');
    await expect(rec([{ metric: 'likes', value: -1, field: 'likeCount' }])).rejects.toThrow('bad_number');
    await expect(rec([{ metric: 'likes', value: null, field: 'likeCount' }])).rejects.toThrow('bad_number');
    await expect(rec([{ metric: 'likes', field: 'likeCount' }])).rejects.toThrow('bad_number');
    await expect(rec([{ metric: 'likes', value: 1 }])).rejects.toThrow('bad_source');
    await svc(`update post_targets set status = 'cancelled' where id = $1::uuid`, [t]);
    await expect(rec([{ metric: 'likes', value: 1, field: 'likeCount' }])).rejects.toThrow('not_published');
  });

  it('lets numbers typed in by hand include reach', async () => {
    const t = await sent(await account('instagram'), 2);
    await svc(`select record_results($1::uuid, $2::uuid, $3::uuid, '{"reach": 120}'::jsonb, 'entered by hand')`, [OWNER, ws, t]);
    expect(await svc(`select 1 from metrics_snapshots where target_id = $1::uuid and metric = 'reach'`, [t])).toHaveLength(1);
  });
});

describe('the reading run', () => {
  it('has a lock of its own, apart from the publishing run', async () => {
    expect((await svc<{ ok: boolean }>(`select engine_runner_lock('pub', 300) as ok`))[0]!.ok).toBe(true);
    expect((await svc<{ ok: boolean }>(`select results_runner_lock('a', 300) as ok`))[0]!.ok).toBe(true);
    expect((await svc<{ ok: boolean }>(`select results_runner_lock('b', 300) as ok`))[0]!.ok).toBe(false);
    await svc(`select results_runner_unlock('a')`);
    expect((await svc<{ ok: boolean }>(`select results_runner_lock('b', 300) as ok`))[0]!.ok).toBe(true);
    await svc(`select results_runner_unlock('b')`);
    await svc(`select engine_runner_unlock('pub')`);
  });

  it('is service role only, and members can read how their own posts were read', async () => {
    for (const fn of ['results_due(1)', `results_mark('${randomUUID()}'::uuid, 'read')`, `results_runner_lock('x', 1)`]) {
      await expect(asAnon(db, (tx) => tx.query(`select * from ${fn}`))).rejects.toThrow(/permission denied/);
      await expect(asUser(db, OWNER, (tx) => tx.query(`select * from ${fn}`))).rejects.toThrow(/permission denied/);
    }
    const t = await sent(await account('threads'), 2);
    await svc(`select results_mark($1::uuid, 'nothing')`, [t]);
    const mine = await asUser(db, OWNER, async (tx) => (await tx.query(`select outcome from result_reads where target_id = $1::uuid`, [t])).rows);
    expect(mine).toEqual([{ outcome: 'nothing' }]);
    const stranger = await asUser(db, randomUUID(), async (tx) => (await tx.query(`select outcome from result_reads`)).rows);
    expect(stranger).toEqual([]);
  });
});
