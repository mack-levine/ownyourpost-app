// Migration 0012: editing and rescheduling a post, approvals, the owner-approval rule, business details
// and the follow-up reminder.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const APPROVER = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;
let acct: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const createPost = async (actor: string, at: string | null, workspace = ws, account = acct) =>
  (await svc<{ id: string }>(`select create_post($1, $2, 'First draft of the caption', $3, 'America/New_York', $4) as id`,
    [actor, workspace, at, JSON.stringify([{ accountId: account, postType: 'text' }])]))[0]!.id;
const update = (actor: string, post: string, caption: string, at: string | null, workspace = ws) =>
  svc(`select update_post($1, $2, $3, $4, $5)`, [actor, workspace, post, caption, at]);
const versionOf = async (post: string) => (await svc<{ v: number }>(`select content_version as v from posts where id = $1`, [post]))[0]!.v;
const decide = async (actor: string, post: string, approve: boolean, comment: string | null = null, version?: number) =>
  svc(`select decide_post($1, $2, $3, $4, $5, $6)`, [actor, ws, post, version ?? await versionOf(post), approve, comment]);
const state = async (post: string) => (await svc<{ post: string; target: string; caption: string; version: number; due: string | null }>(
  `select p.status::text as post, pt.status::text as target, p.base_caption as caption, p.content_version as version, pt.due_at as due
   from posts p join post_targets pt on pt.post_id = p.id where p.id = $1`, [post]))[0]!;
const openAlerts = async (post: string) => (await svc<{ n: number }>(
  `select count(*)::int as n from alerts a join post_targets pt on pt.id = a.target_id where pt.post_id = $1 and a.resolved_at is null`, [post]))[0]!.n;
// A fixed-offset zone where it is `hour` o'clock right now, so the reminder's daytime window is testable at any time.
function zoneWhereHourIs(hour: number): string {
  let offset = hour - new Date().getUTCHours();
  if (offset < -12) offset += 24;
  if (offset > 12) offset -= 24;
  return offset <= 0 ? `Etc/GMT+${-offset}` : `Etc/GMT-${offset}`;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${OWNER}', 'founder@example.test'), ('${ADMIN}', 'admin@example.test'), ('${EDITOR}', 'editor@example.test'),
    ('${APPROVER}', 'approver@example.test'), ('${STRANGER}', 'stranger@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other', 'UTC', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'editor'), ($1, $4, 'approver')`,
    [ws, ADMIN, EDITOR, APPROVER]);
  acct = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'x', 'zip_edits') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('update_post', () => {
  it('changes the caption and the time of a scheduled post and keeps it scheduled', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    const later = inMinutes(600);
    await update(OWNER, post, '  Better caption  ', later);
    const s = await state(post);
    expect(s).toMatchObject({ post: 'scheduled', target: 'scheduled', caption: 'Better caption', version: 2 });
    expect(new Date(s.due!).toISOString()).toBe(later);
    expect((await svc<{ t: string }>(`select scheduled_at as t from posts where id = $1`, [post])).map((r) => new Date(r.t).toISOString())).toEqual([later]);
  });

  it('schedules a draft, and moves a scheduled post back to drafts', async () => {
    const post = await createPost(OWNER, null);
    await update(OWNER, post, 'Ready now', inMinutes(120));
    expect(await state(post)).toMatchObject({ post: 'scheduled', target: 'scheduled' });
    await update(OWNER, post, 'Ready now', null);
    expect(await state(post)).toMatchObject({ post: 'draft', target: 'draft', due: null });
  });

  it("keeps a post that is the owner's turn in place when only the words change, and takes it back when the time moves", async () => {
    const post = await createPost(OWNER, inMinutes(1));
    await svc(`update post_targets set due_at = now() - interval '5 seconds' where post_id = $1`, [post]);
    await svc(`update posts set scheduled_at = now() - interval '5 seconds' where id = $1`, [post]);
    await svc(`select engine_hand_due_to_owner()`);
    expect(await state(post)).toMatchObject({ target: 'awaiting_owner' });
    const at = (await svc<{ t: string }>(`select scheduled_at as t from posts where id = $1`, [post]))[0]!.t;

    await update(OWNER, post, 'Fixed a typo', at);
    expect(await state(post)).toMatchObject({ target: 'awaiting_owner', caption: 'Fixed a typo' });
    expect(await openAlerts(post)).toBe(1);

    await update(OWNER, post, 'Fixed a typo', inMinutes(180));
    expect(await state(post)).toMatchObject({ post: 'scheduled', target: 'scheduled' });
    expect(await openAlerts(post)).toBe(0);
    // and it comes round again at the new time
    await svc(`update post_targets set due_at = now() - interval '5 seconds' where post_id = $1`, [post]);
    expect((await svc<{ n: number }>(`select engine_hand_due_to_owner() as n`))[0]!.n).toBe(1);
    expect(await openAlerts(post)).toBe(1);
  });

  it('never approves: an owner editing or moving a post that waits for approval leaves it waiting (0059)', async () => {
    const post = await createPost(EDITOR, inMinutes(90));
    expect(await state(post)).toMatchObject({ post: 'pending_approval', target: 'pending_approval' });
    await update(OWNER, post, 'Owner fixed the words', (await svc<{ t: string }>(`select scheduled_at as t from posts where id = $1`, [post]))[0]!.t);
    expect(await state(post)).toMatchObject({ post: 'pending_approval', target: 'pending_approval', caption: 'Owner fixed the words' });
    const later = inMinutes(300);
    await update(OWNER, post, 'Owner fixed the words', later);
    const s = await state(post);
    expect(s).toMatchObject({ post: 'pending_approval', target: 'pending_approval' });
    expect(new Date(s.due!).toISOString()).toBe(later);
    expect((await svc<{ after: { status: string } }>(
      `select after from audit_log where subject_id = $1 and action = 'post.update' order by id desc limit 1`, [post]))[0]!.after.status)
      .toBe('pending_approval');
    await decide(OWNER, post, true);
    expect(await state(post)).toMatchObject({ post: 'scheduled', target: 'scheduled' });
  });

  it('refuses a stranger, a past time, an empty caption, another business, and a post that already went out or was cancelled', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await expect(update(STRANGER, post, 'x', inMinutes(90))).rejects.toThrow(/not_allowed/);
    await expect(update(OWNER, post, 'x', inMinutes(-30))).rejects.toThrow(/time_in_past/);
    await expect(update(OWNER, post, '   ', inMinutes(90))).rejects.toThrow(/empty_caption/);
    await expect(update(STRANGER, post, 'x', inMinutes(90), other)).rejects.toThrow(/unknown_post/);
    await svc(`update post_targets set status = 'published' where post_id = $1`, [post]);
    await expect(update(OWNER, post, 'x', inMinutes(90))).rejects.toThrow(/post_in_flight/);
    const gone = await createPost(OWNER, inMinutes(90));
    await svc(`update post_targets set status = 'cancelled' where post_id = $1`, [gone]);
    await expect(update(OWNER, gone, 'x', inMinutes(90))).rejects.toThrow(/post_cancelled/);
  });
});

describe('approvals', () => {
  it("sends an editor's edit of a scheduled post back for approval, then an approver schedules it", async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await update(EDITOR, post, 'Editor changed this', inMinutes(90));
    expect(await state(post)).toMatchObject({ post: 'pending_approval', target: 'pending_approval', caption: 'Editor changed this' });
    await expect(decide(EDITOR, post, true)).rejects.toThrow(/not_allowed/);
    await decide(APPROVER, post, true);
    expect(await state(post)).toMatchObject({ post: 'scheduled', target: 'scheduled' });
    expect(await svc(`select decision, decided_by, content_version from approvals where subject_id = $1`, [post]))
      .toEqual([{ decision: 'approved', decided_by: APPROVER, content_version: 2 }]);
    await expect(decide(APPROVER, post, true)).rejects.toThrow(/nothing_waiting/);
  });

  it('sends a post back to its author with a comment', async () => {
    const post = await createPost(EDITOR, inMinutes(90));
    expect(await state(post)).toMatchObject({ target: 'pending_approval' });
    await decide(OWNER, post, false, ' Mention the mail day ');
    expect(await state(post)).toMatchObject({ post: 'draft', target: 'draft', due: null });
    expect(await svc(`select scheduled_at from posts where id = $1`, [post])).toEqual([{ scheduled_at: null }]); // files under Drafts
    expect(await svc(`select decision, comment from approvals where subject_id = $1`, [post]))
      .toEqual([{ decision: 'changes_requested', comment: 'Mention the mail day' }]);
  });

  it("won't approve words the approver hasn't seen", async () => {
    const post = await createPost(EDITOR, inMinutes(90));
    const seen = await versionOf(post);
    await update(EDITOR, post, 'Changed after the owner opened it', inMinutes(90));
    await expect(decide(OWNER, post, true, null, seen)).rejects.toThrow(/post_changed/);
    expect(await state(post)).toMatchObject({ target: 'pending_approval' });
    await decide(OWNER, post, true);
    expect(await state(post)).toMatchObject({ target: 'scheduled' });
  });

  it("won't approve a post whose time has passed", async () => {
    const post = await createPost(EDITOR, inMinutes(90));
    await svc(`update posts set scheduled_at = now() - interval '1 hour' where id = $1`, [post]);
    await expect(decide(OWNER, post, true)).rejects.toThrow(/time_in_past/);
  });
});

describe('"every change waits for the owner"', () => {
  it("makes an admin's posts wait, and lets only the owner approve or add accounts", async () => {
    await svc(`update workspace_holds set require_owner_approval_for_changes = true where workspace_id = $1`, [ws]);
    const post = await createPost(ADMIN, inMinutes(90));
    expect(await state(post)).toMatchObject({ target: 'pending_approval' });
    await expect(decide(ADMIN, post, true)).rejects.toThrow(/owner_only/);
    await expect(decide(APPROVER, post, true)).rejects.toThrow(/owner_only/);
    await expect(svc(`select add_assisted_account($1, $2, 'x', 'zip_admin_added')`, [ADMIN, ws])).rejects.toThrow(/owner_only/);
    await decide(OWNER, post, true);
    expect(await state(post)).toMatchObject({ target: 'scheduled' });
    // an admin's edit of a scheduled post waits too
    await update(ADMIN, post, 'Admin edit', inMinutes(90));
    expect(await state(post)).toMatchObject({ target: 'pending_approval' });

    await svc(`update workspace_holds set require_owner_approval_for_changes = false where workspace_id = $1`, [ws]);
    expect(await state(await createPost(ADMIN, inMinutes(90)))).toMatchObject({ target: 'scheduled' });
  });
});

describe('update_workspace', () => {
  it('lets the owner rename the business and change its time zone, and nobody else', async () => {
    await svc(`select update_workspace($1, $2, ' Pine Hill Pottery ', 'America/Chicago')`, [OWNER, ws]);
    expect(await svc(`select name, timezone from workspaces where id = $1`, [ws])).toEqual([{ name: "Pine Hill Pottery", timezone: 'America/Chicago' }]);
    await expect(svc(`select update_workspace($1, $2, 'X', 'America/Chicago')`, [ADMIN, ws])).rejects.toThrow(/not_owner/);
    await expect(svc(`select update_workspace($1, $2, 'X', 'Mars/Olympus')`, [OWNER, ws])).rejects.toThrow(/bad_timezone/);
    await expect(svc(`select update_workspace($1, $2, '  ', 'UTC')`, [OWNER, ws])).rejects.toThrow(/bad_name/);
  });
});

describe('the follow-up reminder', () => {
  it('is claimed once, three hours after the first alert, and only in the daytime', async () => {
    const post = await createPost(OWNER, inMinutes(1));
    await svc(`update post_targets set due_at = now() - interval '5 seconds' where post_id = $1`, [post]);
    await svc(`select engine_hand_due_to_owner()`);
    const claimed = async () => (await svc<{ id: string }>(
      `select r.id from engine_claim_reminders() r join post_targets pt on pt.id = r.target_id where pt.post_id = $1`, [post])).length;

    await svc(`select update_workspace($1, $2, 'Pine Hill', $3)`, [OWNER, ws, zoneWhereHourIs(12)]);
    expect(await claimed()).toBe(0); // never pushed yet
    await svc(`update alerts set notified_at = now() - interval '1 hour' where target_id in (select id from post_targets where post_id = $1)`, [post]);
    expect(await claimed()).toBe(0); // too soon
    await svc(`update alerts set notified_at = now() - interval '4 hours' where target_id in (select id from post_targets where post_id = $1)`, [post]);

    await svc(`select update_workspace($1, $2, 'Pine Hill', $3)`, [OWNER, ws, zoneWhereHourIs(2)]);
    expect(await claimed()).toBe(0); // 2 a.m. there: wait for morning
    await svc(`select update_workspace($1, $2, 'Pine Hill', $3)`, [OWNER, ws, zoneWhereHourIs(12)]);
    expect(await claimed()).toBe(1);
    expect(await claimed()).toBe(0); // only once
  });
});
