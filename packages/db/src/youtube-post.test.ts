// Migration 0050: YouTube uploads. Every automatic YouTube post waits for a person to approve that exact
// upload, whoever or whatever wrote it, and any change to the upload takes the approval back.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const APPROVER = randomUUID();
let db: TestDb;
let ws: string;
let yt: string;
let video: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const createPost = async (actor: string, at: string | null, hold = false) => (await svc<{ id: string }>(
  `select create_post($1::uuid, $2::uuid, $3, $4, 'America/New_York', $5::jsonb, $6::uuid[], true, $7) as id`,
  [actor, ws, 'How we glaze a mug\nA look at the kiln on a Tuesday.', at, JSON.stringify([{ accountId: yt, postType: 'video' }]), [video], hold]))[0]!.id;
const target = async (post: string) => (await svc<{ status: string; overrides: Record<string, unknown>; disclosure: Record<string, unknown>; post_type: string }>(
  `select status::text, overrides, disclosure, post_type from post_targets where post_id = $1::uuid`, [post]))[0]!;
const version = async (post: string) => (await svc<{ v: number }>(`select content_version as v from posts where id = $1::uuid`, [post]))[0]!.v;
const approve = async (actor: string, post: string, privacy: string | null, kids: boolean | null, synthetic: boolean | null) =>
  svc(`select approve_youtube_post($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)`, [actor, ws, post, await version(post), privacy, kids, synthetic]);

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test'), ('${APPROVER}', 'approver@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'approver')`, [ws, APPROVER]);
  yt = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'youtube', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
  await svc(`select connect_youtube_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, yt]);
  video = (await svc<{ id: string }>(
    `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, source)
     values ($1::uuid, 'ws/x/kiln.mp4', 'x', 'video/mp4', 1920, 1080, 40000000, 60000, 'upload') returning id`, [ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('connecting', () => {
  it('switches the account to automatic', async () => {
    expect((await svc<{ m: string }>(`select publish_mode as m from social_accounts where id = $1::uuid`, [yt]))[0]!.m).toBe('auto');
  });

  it('takes a Google client ID for the YouTube app, from an operator only', async () => {
    const id = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
    await expect(svc(`select set_youtube_app($1::uuid, $2, 'v1.sealed')`, [OWNER, id])).rejects.toThrow('not_allowed');
    await svc(`insert into engine_config (key, value) values ('operators', $1) on conflict (key) do update set value = excluded.value`, [OWNER]);
    await expect(svc(`select set_youtube_app($1::uuid, '12345', 'v1.sealed')`, [OWNER])).rejects.toThrow('bad_app_id');
    await svc(`select set_youtube_app($1::uuid, $2, 'v1.sealed')`, [OWNER, id]);
    expect((await svc<{ app_id: string }>(`select app_id from platform_apps where provider = 'youtube'`))[0]!.app_id).toBe(id);
    // Other providers keep the numbers-only rule.
    await expect(svc(`insert into platform_apps (provider, app_id, secret_ciphertext) values ('threads', $1, 'x')`, [id])).rejects.toThrow();
  });

  it('carries one video on its own', async () => {
    const photo = (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, source)
       values ($1::uuid, 'ws/x/p.jpg', 'x', 'image/jpeg', 1080, 1080, 1000, 'upload') returning id`, [ws]))[0]!.id;
    await expect(svc(`select create_post($1::uuid, $2::uuid, 'x', null, 'America/New_York', $3::jsonb, $4::uuid[], true)`,
      [OWNER, ws, JSON.stringify([{ accountId: yt, postType: 'feed_image' }]), [photo]])).rejects.toThrow('youtube_one_video');
    const post = await createPost(OWNER, null);
    expect(await target(post)).toMatchObject({ status: 'draft', post_type: 'video' });
  });
});

describe('every upload waits for a person', () => {
  it('holds a post with a time even when the owner wrote it and asked for no hold', async () => {
    const post = await createPost(OWNER, inMinutes(90), false);
    expect((await target(post)).status).toBe('pending_approval');
  });

  it('holds what an API key makes, and its consent cannot be written in', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await svc(`update post_targets set overrides = overrides || '{"consentGiven": true}'::jsonb where post_id = $1::uuid`, [post]);
    expect((await target(post)).overrides.consentGiven).toBeUndefined();
    await svc(`update post_targets set status = 'approved' where post_id = $1::uuid`, [post]);
    expect((await target(post)).status).toBe('pending_approval');
  });

  it('a plain approval is refused until the YouTube choices are made', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await expect(svc(`select decide_post($1::uuid, $2::uuid, $3::uuid, $4, true, null)`, [OWNER, ws, post, await version(post)]))
      .rejects.toThrow('youtube_choices_needed');
    await expect(approve(OWNER, post, null, false, false)).rejects.toThrow('youtube_privacy');
    await expect(approve(OWNER, post, 'public', null, false)).rejects.toThrow('youtube_kids');
    expect((await target(post)).status).toBe('pending_approval');
  });

  it('approving with the choices schedules it, with consent tied to this version', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await approve(OWNER, post, 'unlisted', false, false);
    const t = await target(post);
    expect(t.status).toBe('scheduled');
    expect(t.overrides).toMatchObject({ privacyStatus: 'unlisted', madeForKids: false, consentGiven: true, consentBy: OWNER, consentVersion: 1 });
    expect(t.disclosure).toMatchObject({ containsSyntheticMedia: false });
  });

  it('only the owner answers the synthetic-content question', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await expect(approve(APPROVER, post, 'public', false, true)).rejects.toThrow('synthetic_owner_only');
    await approve(APPROVER, post, 'public', false, null);
    const t = await target(post);
    expect(t.status).toBe('scheduled');
    expect(t.disclosure.containsSyntheticMedia).toBeUndefined();
  });

  it('an edit or a new time takes the approval back', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await approve(OWNER, post, 'public', true, false);
    await svc(`select update_post($1::uuid, $2::uuid, $3::uuid, 'How we glaze a mug, take two', $4)`, [OWNER, ws, post, inMinutes(120)]);
    const t = await target(post);
    expect(t.status).toBe('pending_approval');
    expect(t.overrides.consentGiven).toBeUndefined();
    expect((await svc<{ status: string }>(`select status::text from posts where id = $1::uuid`, [post]))[0]!.status).toBe('pending_approval');

    await approve(OWNER, post, 'public', true, false);
    await svc(`select reschedule_post($1::uuid, $2::uuid, $3::uuid, $4)`, [OWNER, ws, post, inMinutes(180)]);
    expect((await target(post)).status).toBe('pending_approval');
  });

  it('nothing is published without consent', async () => {
    const post = await createPost(OWNER, inMinutes(90));
    await approve(OWNER, post, 'private', false, false);
    // Someone takes the consent away behind the app's back: the account goes back to approval, never out.
    await svc(`update post_targets set overrides = overrides - 'consentGiven' where post_id = $1::uuid`, [post]);
    expect((await target(post)).status).toBe('pending_approval');
    await expect(svc(`update post_targets set status = 'publishing' where post_id = $1::uuid`, [post])).rejects.toThrow('youtube_consent_needed');
  });

  it('a hand-posted YouTube account is not held', async () => {
    const hand = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'youtube', 'pinehillclips') as id`, [OWNER, ws]))[0]!.id;
    const post = (await svc<{ id: string }>(`select create_post($1::uuid, $2::uuid, 'Kiln day', $3, 'America/New_York', $4::jsonb) as id`,
      [OWNER, ws, inMinutes(90), JSON.stringify([{ accountId: hand, postType: 'video' }])]))[0]!.id;
    expect((await target(post)).status).toBe('scheduled');
    // And it is not switched to automatic while such a post is on its way.
    await expect(svc(`select connect_youtube_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, hand])).rejects.toThrow('has_photo_posts');
  });
});
