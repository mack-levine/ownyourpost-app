// Migration 0072: a post's follow-up reply. Who may set it, when it is due, and that a send is never handed out twice.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

async function account(platform: string, mode = 'auto', status = 'active', workspace = ws) {
  return (await svc<{ id: string }>(
    `insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode, status)
     values ($1::uuid, $2::platform, $3, 'zip', 'business', 'vault:test', $4, $5::account_status) returning id`,
    [workspace, platform, randomUUID(), mode, status]))[0]!.id;
}
async function newPost(workspace = ws, owner = OWNER) {
  return (await svc<{ id: string }>(`insert into posts (workspace_id, author_kind, author_id, base_caption) values ($1, 'user', $2, 'Words') returning id`, [workspace, owner]))[0]!.id;
}
async function published(postId: string, accountId: string, minutesAgo: number, extra: { confirmation?: string; overrides?: unknown; status?: string } = {}) {
  return (await svc<{ id: string }>(
    `insert into post_targets (post_id, account_id, status, post_type, platform_post_id, published_at, confirmation, overrides)
     values ($1, $2, $3::target_status, 'text', $4, $5::timestamptz, $6, $7::jsonb) returning id`,
    [postId, accountId, extra.status ?? 'published', `root-${randomUUID()}`, ago(minutesAgo), extra.confirmation ?? 'read_back', JSON.stringify(extra.overrides ?? {})]))[0]!.id;
}
const set = (actor: string, postId: string, body: string, delay: number, enabled = true, workspace = ws) =>
  svc(`select set_follow_up($1, $2, $3, $4, $5, $6)`, [actor, workspace, postId, body, delay, enabled]);
const claim = async () => svc<{ target_id: string; parent_id: string; root_id: string; body: string; attempts: number; platform: string }>(`select * from follow_up_claim(50, 120)`);
const finish = async (target: string, status: string, retryAt: string | null = null, ids = '["r1"]', notTried = false) =>
  (await svc<{ ok: boolean }>(`select follow_up_finish($1, $2, $5::jsonb, 'https://x.com/r1', $3, $4::timestamptz, $6) as ok`, [target, status, status === 'sent' ? null : 'why', retryAt, ids, notTried]))[0]!.ok;
const needed = async () => (await svc<{ n: boolean }>(`select engine_sweep_needed() as n`))[0]!.n;
const switchTo = async (value: string | null) => {
  await svc(`delete from engine_config where key = 'follow_up.enabled'`);
  if (value !== null) await svc(`insert into engine_config (key, value) values ('follow_up.enabled', $1)`, [value]);
};
const sendOf = async (target: string) => (await svc<{ status: string }>(`select status from follow_up_sends where target_id = $1`, [target]))[0]?.status;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'o@example.test'), ('${ADMIN}', 'a@example.test'), ('${EDITOR}', 'e@example.test'), ('${STRANGER}', 's@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other Shop', 'America/New_York', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'editor')`, [ws, ADMIN, EDITOR]);
  // Most tests here are about sending, so the master switch is on; 'the master switch' below turns it off.
  await switchTo('on');
});
afterAll(async () => db.close());

describe('set_follow_up', () => {
  it('lets owners and admins set it, records it, and refuses everyone else', async () => {
    const p = await newPost();
    await set(ADMIN, p, '  Link: https://example.com  ', 15);
    expect(await svc(`select body, delay_minutes, enabled from post_follow_ups where post_id = $1`, [p])).toEqual([{ body: 'Link: https://example.com', delay_minutes: 15, enabled: true }]);
    expect((await svc(`select action from audit_log where subject_id = $1`, [p])).map((r) => r.action)).toEqual(['post.follow_up']);
    await expect(set(EDITOR, p, 'x', 0)).rejects.toThrow(/not_allowed/);
    await expect(set(STRANGER, p, 'x', 0)).rejects.toThrow(/not_allowed/);
    await expect(set(STRANGER, p, 'x', 0, true, other)).rejects.toThrow(/unknown_post/);
    await expect(set(OWNER, p, '   ', 0)).rejects.toThrow(/bad_body/);
    await expect(set(OWNER, p, 'x', -1)).rejects.toThrow(/bad_delay/);
    await expect(set(OWNER, p, 'x', 1441)).rejects.toThrow(/bad_delay/);
    await set(OWNER, p, 'x', 1440, false);
    await expect(asUser(db, OWNER, (tx) => tx.query(`select set_follow_up($1, $2, $3, 'x', 0, true)`, [OWNER, ws, p]))).rejects.toThrow(/permission denied/);
    // Turning off a post that never had one saves nothing.
    const q = await newPost();
    await set(OWNER, q, '', 0, false);
    expect(await svc(`select 1 from post_follow_ups where post_id = $1`, [q])).toEqual([]);
  });

  it('lets members of the business read it, and nobody else', async () => {
    const p = await newPost();
    await set(OWNER, p, 'Read me', 0);
    const mine = await asUser(db, EDITOR, async (tx) => (await tx.query(`select body from post_follow_ups where post_id = $1`, [p])).rows);
    expect(mine).toEqual([{ body: 'Read me' }]);
    const theirs = await asUser(db, STRANGER, async (tx) => (await tx.query(`select body from post_follow_ups where post_id = $1`, [p])).rows);
    expect(theirs).toEqual([]);
    await expect(asUser(db, OWNER, (tx) => tx.query(`update post_follow_ups set body = 'x' where post_id = $1`, [p]))).rejects.toThrow(/permission denied/);
  });
});

describe('follow_up_claim / follow_up_finish', () => {
  it('lets a refusal where nothing went out be fixed, keeps a partial one locked, and does not count local waits as tries', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Far too long', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString(), '[]', true);
    expect((await claim()).find((r) => r.target_id === t)?.attempts).toBe(1);
    await finish(t, 'failed', null, '[]');
    await set(OWNER, p, 'Short', 0);
    expect(await sendOf(t)).toBeUndefined();
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    expect((await claim()).find((r) => r.target_id === t)?.body).toBe('Short');
    await finish(t, 'failed', null, '["r1"]');
    await expect(set(OWNER, p, 'Other', 0)).rejects.toThrow(/already_sent/);
  });

  it('works out a waiting retry again from the new delay when the follow-up is turned off and on', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString());
    await set(OWNER, p, 'Hi', 0, false);
    await set(OWNER, p, 'Hi', 1440);
    expect(await sendOf(t)).toBeUndefined();
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
  });

  it('never replies on a platform the business blocked, new or retry', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    const ws = (await svc(`select workspace_id from post_follow_ups where post_id = $1`, [p]))[0]!.workspace_id;
    await svc(`insert into workspace_holds (workspace_id, blocked_platforms) values ($1, '{bluesky}')
      on conflict (workspace_id) do update set blocked_platforms = '{bluesky}'`, [ws]);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    // A retry made before the block isn't sent either.
    await svc(`update workspace_holds set blocked_platforms = '{}' where workspace_id = $1`, [ws]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString());
    await svc(`update workspace_holds set blocked_platforms = '{bluesky}' where workspace_id = $1`, [ws]);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    await svc(`update workspace_holds set blocked_platforms = '{}' where workspace_id = $1`, [ws]);
  });

  it('does not claim a waiting send that the saved follow-up no longer makes due', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    await claim();
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString());
    // As if a save changed the delay while this retry row was being made.
    await svc(`update post_follow_ups set set_at = now(), delay_minutes = 60 where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    expect(await sendOf(t)).toBe('waiting');
  });

  it('restarts the delay from Save when an unsent follow-up is edited while on', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 120);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '2 hours' where post_id = $1`, [p]);
    // Edited before it went out: the new 60 minutes count from now, so it isn't due straight away.
    await set(OWNER, p, 'Hi again', 60);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    await svc(`update post_follow_ups set set_at = now() - interval '61 minutes' where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
  });

  it('claims a due reply once, under the last part of a thread, and never twice', async () => {
    const x = await account('x');
    const p = await newPost();
    const t = await published(p, x, 20, { overrides: { threadPosted: [{ id: 'part-1' }, { id: 'part-2' }] } });
    await set(OWNER, p, 'Here is the link', 5);
    // set_at is now: the delay counts from saving, not from when the post went out 20 minutes ago.
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    await svc(`update post_follow_ups set set_at = now() - interval '6 minutes' where post_id = $1`, [p]);
    expect(await needed()).toBe(true);
    const got = (await claim()).filter((r) => r.target_id === t);
    expect(got).toEqual([expect.objectContaining({ parent_id: 'part-2', root_id: 'part-1', body: 'Here is the link', attempts: 1, platform: 'x' })]);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    expect(await finish(t, 'sent')).toBe(true);
    expect(await finish(t, 'sent')).toBe(false);
    expect(await svc(`select status, reply_ids, permalink from follow_up_sends where target_id = $1`, [t])).toEqual([{ status: 'sent', reply_ids: ['r1'], permalink: 'https://x.com/r1' }]);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    // Sent: its words and time can't change any more, but it can be turned off.
    await expect(set(OWNER, p, 'Other words', 5)).rejects.toThrow(/already_sent/);
    await set(OWNER, p, 'Here is the link', 5, false);
    // Turning it off with other words (a stale form) keeps what went out, so it can't be turned back on reworded.
    await set(OWNER, p, 'Sneaky words', 60, false);
    expect(await svc(`select body, delay_minutes, enabled from post_follow_ups where post_id = $1`, [p])).toEqual([{ body: 'Here is the link', delay_minutes: 5, enabled: false }]);
    await expect(set(OWNER, p, 'Sneaky words', 60)).rejects.toThrow(/already_sent/);
    await set(OWNER, p, 'Here is the link', 5);
  });

  it('skips hand-posted, unsupported, disconnected, removed, marked-by-hand and unpublished targets', async () => {
    const p = await newPost();
    const skipped = [
      await published(p, await account('x', 'assisted'), 30),
      await published(p, await account('instagram'), 30),
      await published(p, await account('bluesky', 'auto', 'needs_reauth'), 30),
      await published(p, await account('mastodon'), 30, { confirmation: 'owner_marked' }),
      await published(p, await account('bluesky'), 30, { status: 'failed' }),
    ];
    const removed = await published(p, await account('mastodon'), 30);
    await svc(`update post_targets set removed_at = now() where id = $1`, [removed]);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    const got = (await claim()).map((r) => r.target_id);
    for (const s of [...skipped, removed]) expect(got).not.toContain(s);
  });

  it('replies on Threads (0073), but never under a post that may have been out before Threads replies began', async () => {
    const since = (await svc<{ value: string }>(`select value from engine_config where key = 'follow_up.since.threads'`))[0]!.value;
    expect(Number.isNaN(Date.parse(since))).toBe(false);
    const th = await account('threads');
    const b = await account('bluesky');
    // Threads replies began 10 minutes ago.
    await svc(`update engine_config set value = (now() - interval '10 minutes')::text where key = 'follow_up.since.threads'`);
    try {
      const before = await newPost();
      const oldThreads = await published(before, th, 30);
      const oldBluesky = await published(before, b, 30);
      // Tried 20 minutes ago (before the start), confirmed 5 minutes ago (after): it may have been out before, so no reply.
      const late = await newPost();
      const lateThreads = await published(late, th, 5);
      await svc(`update post_targets set first_attempt_at = now() - interval '20 minutes' where id = $1`, [lateThreads]);
      const after = await newPost();
      const newThreads = await published(after, th, 5);
      await svc(`update post_targets set first_attempt_at = now() - interval '6 minutes' where id = $1`, [newThreads]);
      // Started 25 minutes ago, the run crashed before logging the try, a manual Retry wiped first_attempt_at, and it
      // was confirmed 4 minutes ago: the status log still shows it moving to publishing early, so no reply.
      const retried = await newPost();
      const retriedThreads = await published(retried, th, 4);
      await svc(`insert into state_transitions (target_id, from_status, to_status, reason, actor_kind, at)
                 values ($1, 'scheduled', 'publishing', 'publish job started', 'system', now() - interval '25 minutes')`, [retriedThreads]);
      await svc(`update post_targets set first_attempt_at = now() - interval '4 minutes' where id = $1`, [retriedThreads]);
      for (const p of [before, late, after, retried]) {
        await set(OWNER, p, 'Hi', 0);
        await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
      }
      const got = (await claim()).map((r) => r.target_id);
      expect(got).toContain(newThreads);
      expect(got).not.toContain(oldThreads);
      expect(got).not.toContain(lateThreads);
      expect(got).not.toContain(retriedThreads);
      // The post page is told which ones will never reply.
      const early = async (p: string) => (await svc<{ id: string }>(`select follow_up_too_early($1, $2) as id`, [ws, p])).map((r) => r.id);
      expect(await early(before)).toEqual([oldThreads]);
      expect(await early(late)).toEqual([lateThreads]);
      expect(await early(retried)).toEqual([retriedThreads]);
      expect(await early(after)).toEqual([]);
      // Other platforms keep replying as before: no start time is kept for them.
      expect(got).toContain(oldBluesky);
      expect(await svc(`select 1 from follow_up_sends where target_id = any($1::uuid[])`, [[oldThreads, lateThreads]])).toEqual([]);

      // A retry is held to the same rule: a waiting row under an old Threads post (however it got there) isn't claimed or woken for.
      await svc(`insert into follow_up_sends (target_id, post_id, workspace_id, status, first_due_at, due_at)
                 values ($1, $2, $3, 'waiting', now() - interval '1 minute', now() - interval '1 minute')`, [oldThreads, before, ws]);
      expect((await claim()).map((r) => r.target_id)).not.toContain(oldThreads);
      // The every-minute wake applies the same rule to retries.
      expect((await svc<{ d: string }>(`select pg_get_functiondef('engine_sweep_needed()'::regprocedure) as d`))[0]!.d).toMatch(/fs\.status = 'waiting'[\s\S]*follow_up_target_ok/);
      await svc(`delete from follow_up_sends where target_id = $1`, [oldThreads]);
    } finally {
      await svc(`update engine_config set value = $1 where key = 'follow_up.since.threads'`, [since]);
    }
  });

  it('retries a waiting send at its time, and marks a send whose lease ran out as unknown', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
    expect(await finish(t, 'waiting', new Date(Date.now() + 3_600_000).toISOString())).toBe(true);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    await svc(`update follow_up_sends set due_at = now() - interval '1 second' where target_id = $1`, [t]);
    const again = (await claim()).find((r) => r.target_id === t);
    expect(again?.attempts).toBe(2);
    // The run stopped mid-send: the lease runs out and it is never handed out again.
    await svc(`update follow_up_sends set lease_until = now() - interval '1 second' where target_id = $1`, [t]);
    expect(await needed()).toBe(true);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    expect(await sendOf(t)).toBe('unknown');
    expect(await finish(t, 'sent')).toBe(false);
  });

  it('does not wake the run for a retry whose follow-up was turned off', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 10);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    await claim();
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString());
    await set(OWNER, p, 'Hi', 0, false);
    // Clear everything else that could be due in this database.
    await svc(`update follow_up_sends set status = 'sent', lease_until = null where target_id <> $1`, [t]);
    await svc(`update post_follow_ups set enabled = false`);
    await svc(`update post_targets set alerted_at = now()`);
    expect(await needed()).toBe(false);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
  });
});

describe('the master switch', () => {
  it('is off in a fresh database: nothing is due, claimed or woken for, though saving still works', async () => {
    const fresh = await createTestDb();
    try {
      const rows = await asService(fresh, async (tx) => (await tx.query<{ v: string | null; on: boolean; due: number }>(
        `select (select value from engine_config where key = 'follow_up.enabled') as v, follow_up_sending_on() as on,
          (select count(*)::int from follow_up_due_rows(now() + interval '30 days')) as due`)).rows);
      expect(rows).toEqual([{ v: null, on: false, due: 0 }]);
    } finally {
      await fresh.close();
    }
  });

  it('holds every follow-up while off or set to anything but on, and sends each once after it is turned on', async () => {
    const b = await account('bluesky');
    const p = await newPost();
    const t = await published(p, b, 30);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    for (const value of [null, 'off', 'ON', 'true', '']) {
      await switchTo(value);
      expect(await svc(`select follow_up_sending_on() as on`)).toEqual([{ on: false }]);
      expect((await svc<{ target_id: string }>(`select target_id from follow_up_due_rows(now())`)).map((r) => r.target_id)).not.toContain(t);
      expect((await claim()).map((r) => r.target_id)).not.toContain(t);
      expect(await sendOf(t)).toBeUndefined();
    }
    await switchTo('on');
    expect((await claim()).filter((r) => r.target_id === t)).toHaveLength(1);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    expect(await finish(t, 'sent')).toBe(true);
  });

  it('holds a waiting retry and does not wake the run for it while off', async () => {
    const b = await account('mastodon');
    const p = await newPost();
    const t = await published(p, b, 30);
    await set(OWNER, p, 'Hi', 0);
    await svc(`update post_follow_ups set set_at = now() - interval '1 minute' where post_id = $1`, [p]);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
    await finish(t, 'waiting', new Date(Date.now() - 1000).toISOString());
    await switchTo(null);
    // Clear everything else that could wake the run in this database.
    await svc(`update follow_up_sends set status = 'sent', lease_until = null where target_id <> $1`, [t]);
    await svc(`update post_targets set alerted_at = now()`);
    expect(await needed()).toBe(false);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
    expect(await sendOf(t)).toBe('waiting');
    await switchTo('on');
    expect(await needed()).toBe(true);
    expect((await claim()).map((r) => r.target_id)).toContain(t);
  });

  it('gives a new post no follow-up, and published posts from before 0072 never become due', async () => {
    const b = await account('x');
    const p = await newPost();
    const t = await published(p, b, 600);
    expect(await svc(`select * from post_follow_ups where post_id = $1`, [p])).toEqual([]);
    expect((await svc<{ target_id: string }>(`select target_id from follow_up_due_rows(now() + interval '30 days')`)).map((r) => r.target_id)).not.toContain(t);
    expect((await claim()).map((r) => r.target_id)).not.toContain(t);
  });
});
