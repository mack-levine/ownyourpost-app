import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from '../../../../packages/db/src/testing.ts';
import { planMatch, type MatchPost } from './match-post';

const MAIN = 'Kiln day at Pine Hill\nForty mugs, one teapot\nWant in? pinehill.com/join';
const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let video: string;
const acc: Record<string, string> = {};
const svc = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  for (const p of ['youtube', 'x', 'instagram', 'bluesky', 'threads']) {
    acc[p] = (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3, $4) as id`, [OWNER, ws, p, p === 'bluesky' ? 'pinehill.bsky.social' : 'pinehill']))[0]!.id;
  }
  await svc(`select connect_youtube_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, acc.youtube]);
  video = (await svc<{ id: string }>(
    `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, alt_text, source)
     values ($1::uuid, 'ws/x/kiln.mp4', 'x', 'video/mp4', 1080, 1920, 9000000, 20000, 'A kiln opening', 'upload') returning id`, [ws]))[0]!.id;
});
afterAll(async () => db.close());

const load = async (post: string) => (await svc<{ p: MatchPost & { content_version: number } }>(`
  select jsonb_build_object('base_caption', p.base_caption, 'scheduled_at', p.scheduled_at, 'content_version', p.content_version, 'post_targets', (
    select jsonb_agg(jsonb_build_object('id', t.id, 'account_id', t.account_id, 'status', t.status, 'post_type', t.post_type, 'overrides', t.overrides,
      'social_accounts', jsonb_build_object('id', a.id, 'platform', a.platform, 'handle', a.handle, 'publish_mode', a.publish_mode)))
    from post_targets t join social_accounts a on a.id = t.account_id where t.post_id = p.id)) as p
  from posts p where p.id = $1::uuid`, [post]))[0]!.p;
const make = async (targets: object[], parts: object = {}, media: string[] = [], at: string | null = new Date(Date.now() + 7_200_000).toISOString(), main = MAIN) => (await svc<{ id: string }>(
  `select create_post_with_threads($1::uuid, $2::uuid, $3, $4, 'America/New_York', $5::jsonb, $6::uuid[], true, $7::jsonb) as id`,
  [OWNER, ws, main, at, JSON.stringify(targets), media, JSON.stringify(parts)]))[0]!.id;
const of = (p: MatchPost, platform: string) => p.post_targets.find((t) => t.social_accounts!.platform === platform)!;
const save = async (id: string, p: MatchPost & { content_version: number }, platforms: string[], media: string[] = []) => {
  const plan = planMatch(p, new Set(platforms.map((x) => of(p, x).id)), [], []);
  if (!plan.ok) throw new Error(plan.why);
  await svc(`select revise_post_at_version($1::uuid, $2::uuid, $3::uuid, $9, $4, $5, $6::jsonb, $7::uuid[], false, $8::jsonb)`,
    [OWNER, ws, id, p.base_caption, p.scheduled_at, JSON.stringify(plan.targets), media, JSON.stringify(plan.parts), p.content_version]);
  return load(id);
};

describe('match the others, saved for real', () => {
  it('puts YouTube back to the main words and leaves everything else on the post alone', async () => {
    const id = await make([
      { accountId: acc.youtube, postType: 'video', caption: 'A different title' },
      { accountId: acc.x, postType: 'video', caption: 'X says its own thing' },
      { accountId: acc.instagram, postType: 'reel_short' },
    ], {}, [video]);
    const before = await load(id);
    const after = await save(id, before, ['youtube'], [video]);
    expect(of(after, 'youtube').overrides?.caption).toBeUndefined();
    expect(of(after, 'youtube').overrides?.altText).toEqual(['A kiln opening']);
    // A YouTube upload always waits for a person; matching never approves one.
    expect(of(after, 'youtube').status).toBe('pending_approval');
    for (const p of ['x', 'instagram']) expect(of(after, p)).toEqual(of(before, p));
    expect(after).toMatchObject({ base_caption: MAIN, scheduled_at: before.scheduled_at });
    expect(after.content_version).toBe(before.content_version + 1);
  });

  it('gives X the main words without the link', async () => {
    const id = await make([{ accountId: acc.x, postType: 'text', caption: 'Its own' }, { accountId: acc.threads, postType: 'text' }]);
    const after = await save(id, await load(id), ['x']);
    expect(of(after, 'x').overrides?.caption).toBe('Kiln day at Pine Hill\nForty mugs, one teapot');
    expect(of(after, 'threads').overrides?.caption).toBeUndefined();
  });

  it('saves X’s reworded sentence, and nothing when it would have a hole in it', async () => {
    const line = 'Pinehill.com gives every mug a number';
    const id = await make([{ accountId: acc.x, postType: 'text', caption: 'Its own' }, { accountId: acc.threads, postType: 'text' }], {}, [], undefined, `Kiln day\n${line}`);
    const p = await load(id);
    const ids = new Set([of(p, 'x').id]);
    expect(planMatch(p, ids, [], [])).toEqual({ ok: false, why: 'broken' });
    const plan = planMatch(p, ids, [], [], { [line]: 'Pine Hill gives every mug a number' });
    expect(plan).toMatchObject({ ok: true, matched: 1 });
    expect(plan.ok && plan.targets.find((t) => t.accountId === acc.x)?.caption).toBe('Kiln day\nPine Hill gives every mug a number');
  });

  it('splits words too long for the account into a thread, and keeps another account’s own thread', async () => {
    const long = Array.from({ length: 14 }, (_, i) => `Kiln note number ${i + 1} from the back room.`).join(' ');
    const id = await make([{ accountId: acc.bluesky, postType: 'text', caption: 'Short one' }, { accountId: acc.threads, postType: 'text' }],
      { [acc.threads!]: ['Hand cut part one', 'Hand cut part two'] }, [], undefined, long);
    const after = await save(id, await load(id), ['bluesky']);
    expect((of(after, 'bluesky').overrides?.parts as string[]).length).toBeGreaterThan(1);
    expect((of(after, 'bluesky').overrides?.parts as string[]).join(' ')).toBe(long);
    expect(of(after, 'threads').overrides?.parts).toEqual(['Hand cut part one', 'Hand cut part two']);
  });
});

describe('an edit made after the post was read', () => {
  it('is kept: matching saves nothing', async () => {
    const id = await make([{ accountId: acc.x, postType: 'text', caption: 'Its own' }, { accountId: acc.bluesky, postType: 'text', caption: 'Old offer' }]);
    const read = await load(id);
    await svc(`select revise_post_with_threads($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb, '{}', false, '{}'::jsonb)`, [OWNER, ws, id, MAIN, read.scheduled_at,
      JSON.stringify([{ accountId: acc.x, postType: 'text', caption: 'Its own' }, { accountId: acc.bluesky, postType: 'text', caption: 'New offer' }])]);
    await expect(save(id, read, ['x'])).rejects.toThrow('post_changed');
    const now = await load(id);
    expect(of(now, 'bluesky').overrides?.caption).toBe('New offer');
    expect(of(now, 'x').overrides?.caption).toBe('Its own');
  });
});

describe('a change that leaves the version alone', () => {
  const two = () => make([{ accountId: acc.youtube, postType: 'video' }, { accountId: acc.x, postType: 'video', caption: 'Its own' }], {}, [video]);
  it('keeps a post that was sent back as a draft', async () => {
    const id = await two();
    const read = await load(id);
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, $4, false, 'Not yet')`, [OWNER, ws, id, read.content_version]);
    const back = await load(id);
    expect(back).toMatchObject({ content_version: read.content_version, scheduled_at: null });
    await expect(save(id, read, ['x'], [video])).rejects.toThrow('post_changed');
    expect(await load(id)).toEqual(back);
  });
  it('never puts back an account that was cancelled', async () => {
    const id = await two();
    const read = await load(id);
    await svc(`select move_target($1::uuid, 'cancelled', '{}'::jsonb, 'cancelled', $2::uuid)`, [of(read, 'youtube').id, OWNER]);
    await expect(save(id, read, ['x'], [video])).rejects.toThrow('post_changed');
    expect((await load(id)).post_targets.filter((t) => t.status !== 'cancelled')).toHaveLength(1);
  });
});

describe('when it can’t match', () => {
  const post = (platform: string, main: string, own: string | null, extra: object = {}): MatchPost => ({
    base_caption: main, scheduled_at: '2027-01-01T12:00:00Z',
    post_targets: [{ id: 't', account_id: 'a', status: 'scheduled', post_type: 'text', overrides: own ? { caption: own } : {}, social_accounts: { id: 'a', platform, handle: 'pinehill', publish_mode: 'auto', ...extra } }],
  });
  const plan = (p: MatchPost) => planMatch(p, new Set(['t']), [], []);
  it('refuses words the platform won’t take, with no thread to fall back on', () => {
    // Own Your Post can't post a thread to Threads by itself yet.
    expect(plan(post('threads', 'a '.repeat(400).trim(), 'Short'))).toEqual({ ok: false, why: 'no_fit' });
  });
  it('refuses a scheduled post whose main words still have a blank, and does nothing when they already match', () => {
    expect(plan(post('threads', 'Hi [Fill in: name]', 'Own'))).toEqual({ ok: false, why: 'blank' });
    expect(plan(post('threads', 'Same', null))).toEqual({ ok: false, why: 'nothing' });
    expect(plan(post('x', 'https://pinehill.com', 'Own'))).toEqual({ ok: false, why: 'nothing' });
  });
});
