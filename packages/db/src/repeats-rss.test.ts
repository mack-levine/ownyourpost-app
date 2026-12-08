// Migration 0040: repeating posts, drafts from RSS feeds, and blanks kept off the calendar.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
const TZ = 'America/New_York';
let db: TestDb;
let ws: string;
let other: string;
let x: string;
let bsky: string;
let otherX: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const fails = async (sql: string, params: unknown[], code: string) => {
  await expect(svc(sql, params)).rejects.toThrow(code);
};
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const newPost = async (at: string | null, accounts: string[], actor = OWNER, caption = 'Weekly pick-up reminder') =>
  (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, $3, $4::timestamptz, $5, $6::jsonb, '{}', false, false) as id`,
    [actor, ws, caption, at, TZ, JSON.stringify(accounts.map((accountId) => ({ accountId })))]))[0]!.id;
const repeat = (post: string, rule: Record<string, unknown>, actor = OWNER, restartStop: string | null = null) =>
  svc<{ id: string }>(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb, $5::timestamptz) as id`, [actor, ws, post, JSON.stringify(rule), restartStop]);
// Time passes: the series and its posts all move back, as if `days` days had gone by.
const passDays = async (series: string, days: number) => {
  await svc(`update post_series set anchor_at = anchor_at - make_interval(days => $2) where id = $1::uuid`, [series, days]);
  await svc(`update posts set scheduled_at = scheduled_at - make_interval(days => $2) where series_id = $1::uuid`, [series, days]);
  await svc(`update post_targets set due_at = due_at - make_interval(days => $2) where post_id in (select id from posts where series_id = $1::uuid)`, [series, days]);
};
const stoppedAt = async (series: string) =>
  (await svc<{ s: string | null }>(`select stopped_at::text as s from post_series where id = $1::uuid`, [series]))[0]!.s;
interface SeriesPost { id: string; series_index: number; scheduled_at: string; base_caption: string; campaign: string | null; deleted: boolean; statuses: string[] }
const seriesPosts = (series: string) => svc<SeriesPost>(
  `select p.id, p.series_index, p.scheduled_at, p.base_caption, p.campaign, p.deleted_at is not null as deleted,
     array(select t.status::text from post_targets t where t.post_id = p.id order by t.id) as statuses
   from posts p where p.series_id = $1::uuid order by p.series_index`, [series]);
const local = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${EDITOR}', 'editor@example.test'),
    ('${VIEWER}', 'viewer@example.test'), ('${STRANGER}', 'stranger@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', $2, null) as id`, [OWNER, TZ]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other business', $2, null) as id`, [STRANGER, TZ]))[0]!.id;
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'editor')`, [OWNER, ws, EDITOR]);
  await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'viewer')`, [OWNER, ws, VIEWER]);
  x = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  bsky = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'bluesky', 'zip.bsky.social') as id`, [OWNER, ws]))[0]!.id;
  otherX = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'someoneelse') as id`, [STRANGER, other]))[0]!.id;
});
afterAll(async () => db.close());

describe('create_repeating_post', () => {
  const send = (key: string, actor = OWNER) => svc<{ r: { postId: string; again: boolean; repeated: boolean } }>(
    `select create_repeating_post($1::uuid, $2::uuid, $3::uuid, 'Pick-up day', $4::timestamptz, $5, $6::jsonb, '{}', false, 'Pick-up', $7::jsonb) as r`,
    [actor, ws, key, inHours(5), TZ, JSON.stringify([{ accountId: x }]), JSON.stringify({ frequency: 'weekly', every: 1, count: 3 })]);

  it('sending the same form twice opens the first post instead of making a second series', async () => {
    const key = randomUUID();
    const first = (await send(key))[0]!.r;
    expect(first).toMatchObject({ again: false, repeated: true });
    const second = (await send(key))[0]!.r;
    expect(second).toMatchObject({ postId: first.postId, again: true, repeated: true });
    const series = (await svc<{ n: number }>(`select count(*)::int as n from post_series where id = (select series_id from posts where id = $1::uuid)`, [first.postId]))[0]!.n;
    expect(series).toBe(1);
    expect((await svc<{ n: number }>(`select count(*)::int as n from posts where base_caption = 'Pick-up day' and series_index = 0`))[0]!.n).toBe(1);
    // Photo descriptions typed in the form are saved by the send that makes the post, not by a resend.
    const photo = (await svc<{ id: string }>(`insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, source, bytes, width, height)
      values ($1::uuid, 'ws/' || $1::text || '/originals/' || gen_random_uuid() || '/p.jpg', 'pending', 'image/jpeg', 'upload', 420000, 2048, 1536)
      returning id`, [ws]))[0]!.id;
    const withAlt = (k: string, alt: string) => svc(`select create_repeating_post($1::uuid, $2::uuid, $3::uuid, 'Photo day', $4::timestamptz, $5, $6::jsonb, '{}', false, null, $7::jsonb, $8::jsonb)`,
      [OWNER, ws, k, inHours(6), TZ, JSON.stringify([{ accountId: x }]), JSON.stringify({ frequency: 'weekly', every: 1, count: 2 }), JSON.stringify([{ id: photo, alt }])]);
    const altKey = randomUUID();
    await withAlt(altKey, 'A blue mailbox');
    expect((await svc<{ alt_text: string }>(`select alt_text from media_assets where id = $1::uuid`, [photo]))[0]!.alt_text).toBe('A blue mailbox');
    await svc(`select set_media_alt($1::uuid, $2::uuid, $3::uuid, 'Edited later')`, [OWNER, ws, photo]);
    await withAlt(altKey, 'A blue mailbox');
    expect((await svc<{ alt_text: string }>(`select alt_text from media_assets where id = $1::uuid`, [photo]))[0]!.alt_text).toBe('Edited later');
    // Someone else's key is not theirs to replay.
    await expect(send(key, EDITOR)).rejects.toThrow('bad_submission');
  });
});

describe('series_occurrence', () => {
  const at = async (freq: string, every: number, anchor: string, k: number) =>
    new Date((await svc<{ at: string }>(`select series_occurrence($1, $2, $3::timestamptz, $4, $5) as at`, [freq, every, anchor, TZ, k]))[0]!.at).toISOString();

  it('keeps the wall-clock time across a daylight-saving change', async () => {
    // 9:00 on 13 March 2027 is EST (14:00Z); the next day is EDT, so 9:00 is 13:00Z.
    expect(await at('daily', 1, '2027-03-13T14:00:00Z', 1)).toBe('2027-03-14T13:00:00.000Z');
    expect(await at('weekly', 1, '2027-03-06T14:00:00Z', 1)).toBe('2027-03-13T14:00:00.000Z');
    expect(await at('weekly', 1, '2027-03-06T14:00:00Z', 2)).toBe('2027-03-20T13:00:00.000Z');
  });

  it('counts months from the first post, so the 31st falls on the last day of a short month and comes back', async () => {
    expect(await at('monthly', 1, '2027-01-31T14:00:00Z', 1)).toBe('2027-02-28T14:00:00.000Z');
    expect(await at('monthly', 1, '2027-01-31T14:00:00Z', 2)).toBe('2027-03-31T13:00:00.000Z');
  });

  it('every N days steps N days at a time', async () => {
    expect(await at('daily', 3, '2027-01-01T14:00:00Z', 2)).toBe('2027-01-07T14:00:00.000Z');
  });
});

describe('set_post_repeat', () => {
  it('makes each repeat as a real scheduled post, at the same time of day, with the label', async () => {
    const post = await newPost(inHours(2), [x, bsky]);
    await svc(`select set_post_label($1::uuid, $2::uuid, $3::uuid, 'Pick-up day')`, [OWNER, ws, post]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 5 }))[0]!.id;
    const posts = await seriesPosts(series);
    expect(posts.map((p) => p.series_index)).toEqual([0, 1, 2, 3, 4]);
    expect(posts[0]!.id).toBe(post);
    const first = local(posts[0]!.scheduled_at).slice(-5);
    for (const p of posts.slice(1)) {
      expect(local(p.scheduled_at).slice(-5)).toBe(first);
      expect(p.base_caption).toBe('Weekly pick-up reminder');
      expect(p.campaign).toBe('Pick-up day');
      expect(p.statuses).toEqual(['scheduled', 'scheduled']);
    }
    // The count is reached: nothing more is made later.
    expect((await svc<{ n: number }>(`select series_extend_all() as n`))[0]!.n).toBe(0);
    expect(await seriesPosts(series)).toHaveLength(5);
  });

  it('makes only the next 14 days ahead (at least 2), and the hourly job keeps the window filled', async () => {
    // Three hours ahead, so day 14 stays past the window even across a daylight-saving change.
    const post = await newPost(inHours(3), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 60 }))[0]!.id;
    expect(await seriesPosts(series)).toHaveLength(14); // today plus 13 days; day 14 is just past the window
    // Two days later: the window moves on.
    await passDays(series, 2);
    await svc(`select series_extend_all()`);
    expect(await seriesPosts(series)).toHaveLength(16);
    const monthly = await newPost(inHours(3), [x]);
    const m = (await repeat(monthly, { frequency: 'monthly', every: 1, count: 12 }))[0]!.id;
    expect(await seriesPosts(m)).toHaveLength(2); // always at least two coming up, the first included
  });

  it('stops at the end date, in the business’s time zone', async () => {
    const post = await newPost(inHours(1), [x]);
    const day = local(inHours(1)).slice(0, 10);
    const until = new Date(Date.parse(`${day}T12:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
    const series = (await repeat(post, { frequency: 'daily', every: 1, until }))[0]!.id;
    expect(await seriesPosts(series)).toHaveLength(3);
  });

  it('a repeat set up by an editor waits for approval, one by one', async () => {
    const post = await newPost(inHours(4), [x], EDITOR);
    const series = (await repeat(post, { frequency: 'weekly', every: 1, count: 3 }, EDITOR))[0]!.id;
    const posts = await seriesPosts(series);
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.every((p) => p.statuses.every((s) => s === 'pending_approval'))).toBe(true);
    const second = posts[1]!.id;
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, second]);
    expect((await seriesPosts(series))[1]!.statuses).toEqual(['scheduled']);
    expect((await seriesPosts(series))[0]!.statuses).toEqual(['pending_approval']);
  });

  it('changing the series from a repeat replaces the later ones with that post’s words and the new rule', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 6 }))[0]!.id;
    const before = await seriesPosts(series);
    const pivot = before[2]!;
    await svc(`select update_post($1::uuid, $2::uuid, $3::uuid, 'New words from here on', $4::timestamptz)`, [OWNER, ws, pivot.id, pivot.scheduled_at]);
    await repeat(pivot.id, { frequency: 'weekly', every: 1, count: 5 });
    const after = await seriesPosts(series);
    const gone = after.filter((p) => p.series_index > 2 && p.series_index <= 5);
    expect(gone.every((p) => p.deleted)).toBe(true);
    const fresh = after.filter((p) => p.series_index > 5 && !p.deleted);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh[0]!.base_caption).toBe('New words from here on');
    expect(new Date(fresh[0]!.scheduled_at).getTime() - new Date(pivot.scheduled_at).getTime()).toBeGreaterThanOrEqual(7 * 86_400_000 - 3_600_000);
    expect(after.filter((p) => p.series_index < 2).every((p) => !p.deleted)).toBe(true);
  });

  it('a repeat set up from a post still waiting for approval waits too, even when set up by the owner', async () => {
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Held words', $3::timestamptz, $4, $5::jsonb, '{}', false, true) as id`,
      [OWNER, ws, inHours(3), TZ, JSON.stringify([{ accountId: x }])]))[0]!.id;
    const series = (await repeat(post, { frequency: 'weekly', every: 1, count: 3 }))[0]!.id;
    const posts = await seriesPosts(series);
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.every((p) => p.statuses.every((s) => s === 'pending_approval'))).toBe(true);
  });

  it('moving a post to drafts and adding a blank to an account’s words in one save is fine', async () => {
    const post = await newPost(inHours(3), [x]);
    // revise_post writes the account's words before update_post takes the time away; the check reads the end result.
    await svc(`select revise_post($1::uuid, $2::uuid, $3::uuid, 'Weekly pick-up reminder', null, $4::jsonb)`,
      [OWNER, ws, post, JSON.stringify([{ accountId: x, caption: 'Hi [Fill in: the date]' }])]);
    await fails(`select revise_post($1::uuid, $2::uuid, $3::uuid, 'Weekly pick-up reminder', $4::timestamptz, $5::jsonb)`,
      [OWNER, ws, post, inHours(4), JSON.stringify([{ accountId: x, caption: 'Hi [Fill in: the date]' }])], 'has_blanks');
    expect((await svc<{ status: string }>(`select status::text from post_targets where post_id = $1::uuid`, [post]))[0]!.status).toBe('draft');
  });

  it('an account’s own wording with a blank keeps the post off the calendar, and can’t repeat', async () => {
    const create = (at: string | null) => svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Clean words', $3::timestamptz, $4, $5::jsonb, '{}', false, false) as id`,
      [OWNER, ws, at, TZ, JSON.stringify([{ accountId: x, caption: 'Hi [Fill in: the date]' }])]);
    await expect(create(inHours(3))).rejects.toThrow('has_blanks');
    const draft = (await create(null))[0]!.id;   // a draft may hold the blank
    await expect(svc(`update post_targets set due_at = $2::timestamptz where post_id = $1::uuid`, [draft, inHours(3)])).rejects.toThrow('has_blanks');
    // A row saved with a blank before this rule existed can't be approved onto the calendar either.
    const waiting = await newPost(inHours(3), [x], EDITOR);
    await db.exec('alter table post_targets disable trigger post_targets_blank_guard');
    await svc(`update post_targets set overrides = '{"caption":"Hi [Fill in: the date]"}'::jsonb where post_id = $1::uuid`, [waiting]);
    await db.exec('alter table post_targets enable trigger post_targets_blank_guard');
    await expect(svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, waiting])).rejects.toThrow('has_blanks');
    // The same for a blank in the post's main words, saved before the rule.
    const older = await newPost(inHours(3), [x], EDITOR);
    await db.exec('alter table posts disable trigger posts_blank_guard');
    await svc(`update posts set base_caption = 'Open house [Fill in: the date]' where id = $1::uuid`, [older]);
    await db.exec('alter table posts enable trigger posts_blank_guard');
    await expect(svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, older])).rejects.toThrow('has_blanks');
    // Nor brought back from at_risk with one.
    const risky = await newPost(inHours(3), [x]);
    await db.exec('alter table post_targets disable trigger post_targets_blank_guard');
    await svc(`update post_targets set status = 'at_risk', overrides = '{"caption":"Hi [Fill in: the date]"}'::jsonb where post_id = $1::uuid`, [risky]);
    await db.exec('alter table post_targets enable trigger post_targets_blank_guard');
    await expect(svc(`update post_targets set status = 'scheduled' where post_id = $1::uuid`, [risky])).rejects.toThrow('has_blanks');
  });

  it('a later repeat scheduled in another app is kept when stopping, and blocks changing the series from before it', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 5 }))[0]!.id;
    const third = (await seriesPosts(series))[2]!;
    await svc(`update post_targets set status = 'cancelled', scheduled_in_app = 'X' where post_id = $1::uuid`, [third.id]);
    await expect(repeat(post, { frequency: 'weekly', every: 1, count: 3 })).rejects.toThrow('repeat_later_kept');
    expect((await seriesPosts(series)).every((p) => !p.deleted)).toBe(true); // the refused change deleted nothing
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    const rows = await seriesPosts(series);
    expect(rows.filter((p) => !p.deleted).map((p) => p.id)).toEqual([post, third.id]);
  });

  it('stopping also takes a repeat that was moved later than this one on the calendar', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 4 }))[0]!.id;
    const [, second, third, fourth] = await seriesPosts(series);
    // The second repeat is moved past the fourth, then the series is stopped after the third.
    await svc(`update posts set scheduled_at = $2::timestamptz where id = $1::uuid`, [second!.id, new Date(Date.parse(fourth!.scheduled_at) + 3_600_000).toISOString()]);
    await svc(`update post_targets set due_at = $2::timestamptz where post_id = $1::uuid`, [second!.id, new Date(Date.parse(fourth!.scheduled_at) + 3_600_000).toISOString()]);
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, third!.id]);
    const rows = await seriesPosts(series);
    expect(rows.filter((p) => !p.deleted).map((p) => p.id)).toEqual([post, third!.id]);
  });

  it('stopping keeps a repeat that was moved earlier than this one on the calendar', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 4 }))[0]!.id;
    const [, , third, fourth] = await seriesPosts(series);
    const before = new Date(Date.parse(third!.scheduled_at) - 3_600_000).toISOString();
    await svc(`update posts set scheduled_at = $2::timestamptz where id = $1::uuid`, [fourth!.id, before]);
    await svc(`update post_targets set due_at = $2::timestamptz where post_id = $1::uuid`, [fourth!.id, before]);
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, third!.id]);
    expect((await seriesPosts(series)).filter((p) => !p.deleted).map((p) => p.id).sort()).toEqual([post, third!.id, fourth!.id, (await seriesPosts(series))[1]!.id].sort());
  });

  it('stopping waits while a later repeat is going out, so it cannot be tried again after the stop', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 3 }))[0]!.id;
    const [, second] = await seriesPosts(series);
    await svc(`update post_targets set status = 'publishing' where post_id = $1::uuid`, [second!.id]);
    await fails(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post], 'post_in_flight');
    expect(await stoppedAt(series)).toBeNull();
    expect((await seriesPosts(series)).every((p) => !p.deleted)).toBe(true);
  });

  it('stopping from a repeat that was already replaced does nothing', async () => {
    const post = await newPost(inHours(3), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 6 }))[0]!.id;
    const stale = (await seriesPosts(series))[3]!;
    await repeat(post, { frequency: 'daily', every: 2, count: 6 });
    await expect(svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, stale.id])).rejects.toThrow('unknown_post');
    expect((await svc<{ s: string | null }>(`select stopped_at as s from post_series where id = $1::uuid`, [series]))[0]!.s).toBeNull();
  });

  it('stopping cancels every account that can still be cancelled on a repeat that has to stay', async () => {
    const post = await newPost(inHours(3), [x, bsky]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 4 }))[0]!.id;
    const [, second, third] = await seriesPosts(series);
    // One account of the second repeat is scheduled in X's own app; one account of the third already went out.
    await svc(`update post_targets set status = 'cancelled', scheduled_in_app = 'X' where post_id = $1::uuid and account_id = $2::uuid`, [second!.id, x]);
    await svc(`update post_targets set status = 'published' where post_id = $1::uuid and account_id = $2::uuid`, [third!.id, x]);
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    const rows = await svc<{ id: string; deleted: boolean; account_id: string; status: string; in_app: string | null }>(
      `select p.id, p.deleted_at is not null as deleted, t.account_id, t.status::text, t.scheduled_in_app as in_app
         from posts p join post_targets t on t.post_id = p.id where p.id = any($1::uuid[]) order by p.series_index, t.account_id`,
      [[second!.id, third!.id]]);
    expect(rows.every((r) => !r.deleted)).toBe(true);
    const of = (id: string, acct: string) => rows.find((r) => r.id === id && r.account_id === acct)!;
    expect(of(second!.id, x)).toMatchObject({ status: 'cancelled', in_app: 'X' });
    expect(of(second!.id, bsky).status).toBe('cancelled');
    expect(of(third!.id, x).status).toBe('published');
    expect(of(third!.id, bsky).status).toBe('cancelled');
  });

  it('a series that had to wait for approval keeps waiting when it is changed from an approved repeat', async () => {
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Held series', $3::timestamptz, $4, $5::jsonb, '{}', false, true) as id`,
      [OWNER, ws, inHours(3), TZ, JSON.stringify([{ accountId: x }])]))[0]!.id;
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 6 }))[0]!.id;
    const second = (await seriesPosts(series))[1]!;
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, second.id]);
    expect((await seriesPosts(series))[1]!.statuses).toEqual(['scheduled']);
    await repeat(second.id, { frequency: 'daily', every: 1, count: 6 });
    const fresh = (await seriesPosts(series)).filter((p) => p.series_index > 5 && !p.deleted);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((p) => p.statuses.every((st) => st === 'pending_approval'))).toBe(true);
  });

  it('a series set up by someone whose posts wait for approval keeps waiting after an owner changes it', async () => {
    const post = await newPost(inHours(3), [x], EDITOR);
    await svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, 1, true, null)`, [OWNER, ws, post]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 5 }, EDITOR))[0]!.id;
    expect((await svc<{ hold: boolean }>(`select hold from post_series where id = $1::uuid`, [series]))[0]!.hold).toBe(true);
    await repeat(post, { frequency: 'daily', every: 2, count: 5 });
    const fresh = (await seriesPosts(series)).filter((p) => p.series_index > 4 && !p.deleted);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((p) => p.statuses.every((st) => st === 'pending_approval'))).toBe(true);
  });

  it('a repeat replaced by a change can’t be restored; one deleted by a stop can', async () => {
    const post = await newPost(inHours(3), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 6 }))[0]!.id;
    const old = (await seriesPosts(series))[3]!;
    await repeat(post, { frequency: 'daily', every: 2, count: 6 });
    await expect(svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, old.id])).rejects.toThrow('replaced_by_repeat');
    const latest = (await seriesPosts(series)).filter((p) => !p.deleted);
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    await svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, latest[1]!.id]);
    expect((await seriesPosts(series)).find((p) => p.id === latest[1]!.id)!.deleted).toBe(false);
    // Starting the series again marks what the stop deleted as replaced too, so it can't double up later.
    await repeat(post, { frequency: 'daily', every: 2, count: 6 }, OWNER, await stoppedAt(series));
    await expect(svc(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, latest[2]!.id])).rejects.toThrow('replaced_by_repeat');
  });

  it('changing twice still counts only the posts that are left toward the number', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 6 }))[0]!.id;
    const pivot = (await seriesPosts(series))[2]!;
    await repeat(pivot.id, { frequency: 'daily', every: 1, count: 6 });
    const again = (await seriesPosts(series)).find((p) => p.series_index > 5 && !p.deleted)!;
    await repeat(again.id, { frequency: 'daily', every: 1, count: 6 });
    expect((await seriesPosts(series)).filter((p) => !p.deleted)).toHaveLength(6);
  });

  it('stopping deletes the later repeats that have not gone out and makes no more', async () => {
    const post = await newPost(inHours(3), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 30 }))[0]!.id;
    const n = (await svc<{ n: number }>(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid) as n`, [OWNER, ws, post]))[0]!.n;
    expect(n).toBe(13);
    const rows = await seriesPosts(series);
    expect(rows.filter((p) => !p.deleted).map((p) => p.id)).toEqual([post]);
    await svc(`update post_series set anchor_at = anchor_at - interval '5 days' where id = $1::uuid`, [series]);
    expect((await svc<{ n: number }>(`select series_extend_all() as n`))[0]!.n).toBe(0);
    // Saving the repeat again does not start it up by itself (a page left open from before the stop)...
    await expect(repeat(post, { frequency: 'weekly', every: 1, count: 2 })).rejects.toThrow('repeat_stopped');
    expect((await svc<{ s: string | null }>(`select stopped_at as s from post_series where id = $1::uuid`, [series]))[0]!.s).not.toBeNull();
    // ...choosing to start it again does.
    await repeat(post, { frequency: 'weekly', every: 1, count: 2 }, OWNER, await stoppedAt(series));
    expect(await stoppedAt(series)).toBeNull();
  });

  it('a restart counts only for the stop it was shown for, not a newer one', async () => {
    const post = await newPost(inHours(3), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 4 }))[0]!.id;
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    const first = await stoppedAt(series);
    await repeat(post, { frequency: 'daily', every: 1, count: 4 }, OWNER, first);
    await svc(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post]);
    // A form opened during the first stop still carries its time.
    await expect(repeat(post, { frequency: 'daily', every: 1, count: 4 }, OWNER, first)).rejects.toThrow('repeat_stopped');
    expect(await stoppedAt(series)).not.toBeNull();
    // Two people open the stopped series; the first restarts it, the second's form is now stale.
    const second = await stoppedAt(series);
    await repeat(post, { frequency: 'daily', every: 1, count: 4 }, OWNER, second);
    await expect(repeat(post, { frequency: 'weekly', every: 1, count: 2 }, EDITOR, second)).rejects.toThrow('repeat_restarted');
    expect((await svc<{ frequency: string }>(`select frequency from post_series where id = $1::uuid`, [series]))[0]!.frequency).toBe('daily');
  });

  it('a deleted repeat scheduled in another app still blocks changing the series', async () => {
    const post = await newPost(inHours(1), [x]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 5 }))[0]!.id;
    const third = (await seriesPosts(series))[2]!;
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, third.id]);
    await svc(`update post_targets set scheduled_in_app = 'X' where post_id = $1::uuid`, [third.id]);
    await expect(repeat(post, { frequency: 'weekly', every: 1, count: 3 })).rejects.toThrow('repeat_later_kept');
  });

  it('never makes a second post for an account at a time the series already has one', async () => {
    const post = await newPost(inHours(1), [x, bsky]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 30 }))[0]!.id;
    const made = await seriesPosts(series);
    const last = made.at(-1)!;
    await passDays(series, 2);   // two days pass, so the next slot is inside the window
    const next = new Date((await svc<{ at: string }>(`select series_occurrence(frequency, every, anchor_at, tz, next_k) as at from post_series where id = $1::uuid`, [series]))[0]!.at).toISOString();
    // Move day 3's post onto the next slot for X only, as a person editing its time would; Bluesky's copy of
    // the slot is still free.
    const moved = made[3]!.id;
    await svc(`update posts set scheduled_at = $2::timestamptz where id = $1::uuid`, [moved, next]);
    await svc(`update post_targets set due_at = $2::timestamptz where post_id = $1::uuid and account_id = $3::uuid`, [moved, next, x]);
    await svc(`update post_targets set status = 'cancelled' where post_id = $1::uuid and account_id = $2::uuid`, [moved, bsky]);
    await svc(`select series_extend_all()`);
    const slot = next;
    const at = await svc<{ account_id: string }>(
      `select t.account_id from post_targets t join posts p on p.id = t.post_id
       where p.series_id = $1::uuid and p.deleted_at is null and t.status <> 'cancelled' and t.due_at = $2::timestamptz`, [series, slot]);
    expect(at.map((r) => r.account_id).sort()).toEqual([x, bsky].sort());
    expect((await seriesPosts(series)).some((p) => p.series_index > last.series_index)).toBe(true);
    // Nor can a person move another repeat onto a slot the series already has for that account.
    const other = (await seriesPosts(series)).find((p) => !p.deleted && p.id !== moved && p.series_index > 3)!;
    await fails(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, other.id, slot], 'repeat_slot_taken');
    // Nor bring back a deleted repeat whose time another one now has.
    const gone = (await seriesPosts(series)).find((p) => !p.deleted && p.id !== moved && p.id !== other.id && p.series_index > 3)!;
    await svc(`select delete_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, gone.id]);
    await svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, other.id, gone.scheduled_at]);
    await fails(`select restore_post($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, gone.id], 'repeat_slot_taken');
    // Nor record a new time from the platform's app that another repeat already has.
    const inApp = (await seriesPosts(series)).find((p) => !p.deleted && ![moved, other.id, gone.id].includes(p.id) && p.series_index > 3)!;
    await svc(`update post_targets set status = 'cancelled', scheduled_in_app = 'X' where post_id = $1::uuid`, [inApp.id]);
    await fails(`select set_in_app_time($1::uuid, $2::uuid, $3::uuid, $4::timestamptz)`, [OWNER, ws, inApp.id, slot], 'repeat_slot_taken');
  });

  it('pauses, with the reason, when a repeat can’t be made', async () => {
    const acct = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'threads', 'zip.pause') as id`, [OWNER, ws]))[0]!.id;
    const post = await newPost(inHours(1), [acct]);
    const series = (await repeat(post, { frequency: 'daily', every: 1, count: 30 }))[0]!.id;
    await svc(`update social_accounts set removed_at = now() where id = $1::uuid`, [acct]);
    await passDays(series, 3);
    await svc(`select series_extend_all()`);
    const s = (await svc<{ paused_at: string | null; paused_reason: string | null }>(`select paused_at, paused_reason from post_series where id = $1::uuid`, [series]))[0]!;
    expect(s.paused_at).not.toBeNull();
    expect(s.paused_reason).toMatch(/unknown_account/);
  });

  it('refuses a draft, a post without an end, a bad rule and a viewer', async () => {
    const draft = await newPost(null, [x]);
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, draft, '{"frequency":"daily","count":3}'], 'repeat_needs_time');
    const post = await newPost(inHours(1), [x]);
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"daily"}'], 'repeat_needs_end');
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"hourly","count":3}'], 'bad_repeat');
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"weekly","every":13,"count":3}'], 'bad_repeat');
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"daily","count":1}'], 'bad_repeat_count');
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [OWNER, ws, post, '{"frequency":"daily","until":"2020-01-01"}'], 'bad_repeat_until');
    await fails(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, $4::jsonb)`, [VIEWER, ws, post, '{"frequency":"daily","count":3}'], 'not_allowed');
    await fails(`select stop_post_repeat($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, post], 'not_repeating');
  });

  it('members can read a business’s series; others can’t, and nobody writes them directly', async () => {
    const post = await newPost(inHours(1), [x]);
    await repeat(post, { frequency: 'weekly', every: 1, count: 2 });
    const mine = await asUser(db, VIEWER, async (tx) => (await tx.query(`select id from post_series where workspace_id = $1::uuid`, [ws])).rows);
    expect(mine.length).toBeGreaterThan(0);
    const theirs = await asUser(db, STRANGER, async (tx) => (await tx.query(`select id from post_series where workspace_id = $1::uuid`, [ws])).rows);
    expect(theirs).toHaveLength(0);
    const write = await asUser(db, OWNER, (tx) => tx.query(`update post_series set every = 2`).catch(() => ({ affectedRows: 0 })));
    expect(write.affectedRows ?? 0).toBe(0);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select set_post_repeat($1::uuid, $2::uuid, $3::uuid, '{}'::jsonb)`, [OWNER, ws, post]))).rejects.toThrow();
  });
});

describe('blanks stay off the calendar', () => {
  it('a post with a [Fill in: ...] blank saves as a draft but can’t get a time', async () => {
    const caption = 'New on the blog\n\n[Fill in: one line on why it is worth reading]\n\nhttps://example.com/a';
    await fails(`select create_post($1::uuid, $2::uuid, $3, $4::timestamptz, $5, $6::jsonb, '{}', false, false)`,
      [OWNER, ws, caption, inHours(2), TZ, JSON.stringify([{ accountId: x }])], 'has_blanks');
    const draft = await newPost(null, [x], OWNER, caption);
    await fails(`select update_post($1::uuid, $2::uuid, $3::uuid, $4, $5::timestamptz)`, [OWNER, ws, draft, caption, inHours(2)], 'has_blanks');
    await svc(`select update_post($1::uuid, $2::uuid, $3::uuid, 'Worth reading: how we pack a box', $4::timestamptz)`, [OWNER, ws, draft, inHours(2)]);
  });
});

describe('RSS feeds', () => {
  const add = (url: string, accounts: string[], actor = OWNER) =>
    svc<{ id: string }>(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[]) as id`, [actor, ws, url, accounts]);
  const item = (n: number) => ({
    key: `https://example.com/post-${n}`, title: `Post ${n}`, link: `https://example.com/post-${n}`,
    publishedAt: new Date(Date.UTC(2026, 10, n)).toISOString(), caption: `Post ${n}\n\n[Fill in: why]\n\nhttps://example.com/post-${n}`,
  });
  const record = async (feed: string, items: object[]) =>
    (await svc<{ n: number }>(`select rss_record($1::uuid, 'Pine Hill blog', $2::jsonb) as n`, [feed, JSON.stringify(items)]))[0]!.n;
  const drafts = (feed: string) => svc<{ title: string; post_id: string | null; status: string | null; scheduled_at: string | null; base_caption: string | null }>(
    `select i.title, i.post_id, p.status::text, p.scheduled_at, p.base_caption from rss_items i left join posts p on p.id = i.post_id
     where i.feed_id = $1::uuid order by i.title`, [feed]);

  it('checks the address and the accounts when a feed is added', async () => {
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'ftp://example.com/feed', [x]], 'bad_url');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'https://example.com/feed', []], 'no_accounts');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'https://example.com/feed', [otherX]], 'unknown_account');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [VIEWER, ws, 'https://example.com/feed', [x]], 'not_allowed');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'https://me:secret@example.com/feed', [x]], 'url_has_login');
    await add('https://example.com/feed', [x]);
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'https://example.com/feed', [x]], 'feed_exists');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'https://example.com/feed#latest', [x]], 'feed_exists');
    await fails(`select rss_add_feed($1::uuid, $2::uuid, $3, $4::uuid[])`, [OWNER, ws, 'HTTPS://Example.COM/feed', [x]], 'feed_exists');
  });

  it('a feed that was empty at its first read drafts every new item after', async () => {
    const feed = (await add('https://example.com/empty.xml', [x]))[0]!.id;
    expect(await record(feed, [])).toBe(0);
    expect(await record(feed, [item(6), item(5)])).toBe(2);
    const wait = (await svc<{ wait: number }>(`select extract(epoch from next_check_at - now())::int as wait from rss_feeds where id = $1::uuid`, [feed]))[0]!.wait;
    expect(wait).toBeLessThanOrEqual(25 * 60);
  });

  it('the first read makes a draft from the newest item only; later reads make one per new item, once', async () => {
    const feed = (await add('https://example.com/first.xml', [x, bsky]))[0]!.id;
    expect(await record(feed, [item(3), item(2), item(1)])).toBe(1);
    let rows = await drafts(feed);
    expect(rows).toHaveLength(3);
    const made = rows.filter((r) => r.post_id);
    expect(made.map((r) => r.title)).toEqual(['Post 3']);
    expect(made[0]!.status).toBe('draft');
    expect(made[0]!.scheduled_at).toBeNull();
    expect(made[0]!.base_caption).toBe(item(3).caption);
    const targets = await svc<{ status: string }>(`select status::text from post_targets where post_id = $1::uuid`, [made[0]!.post_id]);
    expect(targets.map((t) => t.status)).toEqual(['draft', 'draft']);

    expect(await record(feed, [item(4), item(3), item(2)])).toBe(1);
    expect(await record(feed, [item(4), item(3), item(2)])).toBe(0);
    rows = await drafts(feed);
    expect(rows.filter((r) => r.post_id).map((r) => r.title)).toEqual(['Post 3', 'Post 4']);
    const f = (await svc<{ title: string; ok_at: string | null; last_error: string | null }>(`select title, ok_at, last_error from rss_feeds where id = $1::uuid`, [feed]))[0]!;
    expect(f).toMatchObject({ title: 'Pine Hill blog', last_error: null });
    expect(f.ok_at).not.toBeNull();
  });

  it('makes at most 10 drafts in one read; the rest wait for the next', async () => {
    const feed = (await add('https://example.com/burst.xml', [x]))[0]!.id;
    await record(feed, [item(1)]);
    const burst = Array.from({ length: 14 }, (_, i) => item(i + 10)).reverse();
    expect(await record(feed, burst)).toBe(10);
    expect(await record(feed, burst)).toBe(4);
  });

  it('notes a failure and waits longer each time; a removed feed is left alone', async () => {
    const feed = (await add('https://example.com/broken.xml', [x]))[0]!.id;
    await svc(`select rss_failed($1::uuid, 'The page took too long to answer.')`, [feed]);
    await svc(`select rss_failed($1::uuid, 'The page took too long to answer.')`, [feed]);
    const f = (await svc<{ failures: number; wait: number }>(
      `select failures, extract(epoch from next_check_at - now())::int as wait from rss_feeds where id = $1::uuid`, [feed]))[0]!;
    expect(f.failures).toBe(2);
    expect(f.wait).toBeGreaterThan(3500);
    await svc(`select rss_remove_feed($1::uuid, $2::uuid, $3::uuid)`, [OWNER, ws, feed]);
    expect(await record(feed, [item(1)])).toBe(0);
  });

  it('stops with a reason when the person who added the feed can no longer write posts', async () => {
    const feed = (await add('https://example.com/editor.xml', [x], EDITOR))[0]!.id;
    await record(feed, [item(1)]);
    await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'viewer')`, [OWNER, ws, EDITOR]);
    expect(await record(feed, [item(2), item(1)])).toBe(0);
    const f = (await svc<{ last_error: string }>(`select last_error from rss_feeds where id = $1::uuid`, [feed]))[0]!;
    expect(f.last_error).toMatch(/not_allowed/);
    expect((await drafts(feed)).filter((r) => r.title === 'Post 2')).toHaveLength(0);
    await svc(`select set_member_role($1::uuid, $2::uuid, $3::uuid, 'editor')`, [OWNER, ws, EDITOR]);
  });
});
