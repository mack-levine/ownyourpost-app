// Migration 0008: hand-posted accounts, the composer's create_post, and the wake-on-work check.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;
let other: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const addAccount = async (actor: string, platform: string, handle: string, workspace = ws) =>
  (await svc<{ id: string }>(`select add_assisted_account($1, $2, $3, $4) as id`, [actor, workspace, platform, handle]))[0]!.id;
const createPost = async (actor: string, at: string | null, targets: unknown[], workspace = ws) =>
  (await svc<{ id: string }>(`select create_post($1, $2, 'Mail day: three new pen pals', $3, 'America/New_York', $4) as id`,
    [actor, workspace, at, JSON.stringify(targets)]))[0]!.id;
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${OWNER}', 'founder@example.test'), ('${EDITOR}', 'editor@example.test'), ('${STRANGER}', 'stranger@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  other = (await svc<{ id: string }>(`select create_workspace($1, null, 'Other Co', 'Other', 'UTC', null) as id`, [STRANGER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor')`, [ws, EDITOR]);
  await svc(`update workspace_holds set blocked_platforms = '{linkedin}' where workspace_id = $1`, [ws]);
});
afterAll(async () => db.close());

describe('the wake-on-work check', () => {
  it('stays asleep with nothing to do, wakes for a post needing pre-flight, then sleeps again', async () => {
    expect((await svc<{ n: boolean }>(`select engine_sweep_needed() as n`))[0]!.n).toBe(false);
    const acct = await addAccount(OWNER, 'x', 'pinehillpots_sleep');
    const post = await createPost(OWNER, inMinutes(10), [{ accountId: acct, postType: 'text' }]);
    expect((await svc<{ n: boolean }>(`select engine_sweep_needed() as n`))[0]!.n).toBe(true);
    // the sweeper ran pre-flight; the post is 10 minutes out, so no job is needed yet
    await svc(`update post_targets set preflight_at = now() where post_id = $1`, [post]);
    expect((await svc<{ n: boolean }>(`select engine_sweep_needed() as n`))[0]!.n).toBe(false);
    // two minutes out with no job: wake
    await svc(`update post_targets set due_at = now() + interval '1 minute' where post_id = $1`, [post]);
    expect((await svc<{ n: boolean }>(`select engine_sweep_needed() as n`))[0]!.n).toBe(true);
    await svc(`update post_targets set status = 'cancelled' where post_id = $1`, [post]);
  });
});

describe('add_assisted_account', () => {
  it('adds a hand-posted account with no login token, cleaning up the handle', async () => {
    const id = await addAccount(OWNER, 'x', '  @PineHillPots ');
    expect(await svc(`select handle, publish_mode, token_ref from social_accounts where id = $1`, [id]))
      .toEqual([{ handle: 'pinehillpots', publish_mode: 'assisted', token_ref: null }]);
  });

  it('refuses editors, strangers, blocked platforms and bad handles', async () => {
    await expect(addAccount(EDITOR, 'x', 'a')).rejects.toThrow(/not_allowed/);
    await expect(addAccount(STRANGER, 'x', 'a')).rejects.toThrow(/not_allowed/);
    await expect(addAccount(OWNER, 'linkedin', 'zip')).rejects.toThrow(/platform_blocked/);
    await expect(addAccount(OWNER, 'x', 'no spaces please')).rejects.toThrow(/bad_handle/);
  });

  it('is not callable by signed-in clients', async () => {
    await expect(asUser(db, OWNER, (tx) => tx.query(`select add_assisted_account($1, $2, 'x', 'z')`, [OWNER, ws])))
      .rejects.toThrow(/permission denied/);
  });
});

describe('create_post', () => {
  let x: string;
  let bsky: string;
  beforeAll(async () => {
    x = await addAccount(OWNER, 'x', 'zip_compose');
    bsky = await addAccount(OWNER, 'bluesky', 'zip.bsky.social');
  });

  it('schedules one target per account for an owner, with per-account captions and a logged transition', async () => {
    const at = inMinutes(90);
    const post = await createPost(OWNER, at, [{ accountId: x, postType: 'text', caption: 'Short one for X' }, { accountId: bsky, postType: 'text' }]);
    expect(await svc(`select status from posts where id = $1`, [post])).toEqual([{ status: 'scheduled' }]);
    const rows = await svc<{ caption: string; status: string; due: boolean }>(
      `select v.caption, v.status::text as status, (v.due_at = engine_ms($2::timestamptz)) as due
       from engine_targets v where v.post_id = $1 order by v.caption`, [post, at]);
    expect(rows).toEqual([
      { caption: 'Mail day: three new pen pals', status: 'scheduled', due: true },
      { caption: 'Short one for X', status: 'scheduled', due: true },
    ]);
    expect(await svc(`select to_status::text as s, reason from state_transitions st join post_targets pt on pt.id = st.target_id where pt.post_id = $1`, [post]))
      .toEqual([{ s: 'scheduled', reason: 'created in the composer' }, { s: 'scheduled', reason: 'created in the composer' }]);
  });

  it("sends an editor's post for approval, and saves a draft when there's no time", async () => {
    const forApproval = await createPost(EDITOR, inMinutes(90), [{ accountId: x, postType: 'text' }]);
    expect(await svc(`select status from posts where id = $1`, [forApproval])).toEqual([{ status: 'pending_approval' }]);
    const draft = await createPost(OWNER, null, [{ accountId: x, postType: 'text' }]);
    expect(await svc(`select status from posts where id = $1`, [draft])).toEqual([{ status: 'draft' }]);
  });

  it("refuses a past time, another business's account, no accounts and a stranger", async () => {
    await expect(createPost(OWNER, inMinutes(-10), [{ accountId: x }])).rejects.toThrow(/time_in_past/);
    const theirs = await addAccount(STRANGER, 'x', 'someone', other);
    await expect(createPost(OWNER, inMinutes(90), [{ accountId: theirs }])).rejects.toThrow(/unknown_account/);
    await expect(createPost(OWNER, inMinutes(90), [])).rejects.toThrow(/no_accounts/);
    await expect(createPost(STRANGER, inMinutes(90), [{ accountId: x }])).rejects.toThrow(/not_allowed/);
  });
});

describe('remove_account (migration 0009)', () => {
  const remove = (actor: string, acct: string) => svc(`select remove_account($1, $2, $3)`, [actor, ws, acct]);

  it('refuses while a post is still waiting, then removes the account and lets the same handle come back', async () => {
    const acct = await addAccount(OWNER, 'x', 'zip_wrong_business');
    const post = await createPost(OWNER, inMinutes(90), [{ accountId: acct, postType: 'text' }]);
    await expect(remove(EDITOR, acct)).rejects.toThrow(/not_allowed/);
    await expect(remove(OWNER, acct)).rejects.toThrow(/has_open_posts/);

    await svc(`update post_targets set status = 'cancelled' where post_id = $1`, [post]);
    await remove(OWNER, acct);
    expect(await svc(`select status, removed_at is not null as removed from social_accounts where id = $1`, [acct]))
      .toEqual([{ status: 'revoked', removed: true }]);
    await expect(createPost(OWNER, inMinutes(90), [{ accountId: acct }])).rejects.toThrow(/unknown_account/);
    await expect(remove(OWNER, acct)).rejects.toThrow(/unknown_account/);

    expect(await addAccount(OWNER, 'x', '@zip_wrong_business')).toBe(acct); // back, same row
    expect(await svc(`select status, removed_at from social_accounts where id = $1`, [acct])).toEqual([{ status: 'active', removed_at: null }]);
    await expect(addAccount(OWNER, 'x', 'zip_wrong_business')).rejects.toThrow(/exists/);
  });
});

describe('engine_hand_due_to_owner (migration 0010)', () => {
  it('hands a due post on a hand-posted account to the owner once, with a your-turn alert', async () => {
    const acct = await addAccount(OWNER, 'x', 'zip_hand_off');
    const post = await createPost(OWNER, inMinutes(1), [{ accountId: acct, postType: 'text' }]);
    expect((await svc<{ n: number }>(`select engine_hand_due_to_owner() as n`))[0]!.n).toBe(0); // not due yet
    await svc(`update post_targets set due_at = now() - interval '5 seconds' where post_id = $1`, [post]);
    expect((await svc<{ n: number }>(`select engine_hand_due_to_owner() as n`))[0]!.n).toBe(1);
    expect((await svc<{ n: number }>(`select engine_hand_due_to_owner() as n`))[0]!.n).toBe(0); // only once
    expect(await svc(`select status::text as s, alerted_at is not null as alerted from post_targets where post_id = $1`, [post]))
      .toEqual([{ s: 'awaiting_owner', alerted: true }]);
    expect(await svc(`select severity, code, message from alerts a join post_targets pt on pt.id = a.target_id where pt.post_id = $1`, [post]))
      .toEqual([{ severity: 'amber', code: 'assisted.your_turn', message: "Time to post on Pine Hill Pottery's X account @zip_hand_off. The caption is ready to copy." }]);
    expect(await svc(`select status from posts where id = $1`, [post])).toEqual([{ status: 'publishing' }]);
    // nothing left for the sweeper to do about it
    expect((await svc<{ n: boolean }>(`select exists (select 1 from post_targets where post_id = $1 and alerted_at is null) as n`, [post]))[0]!.n).toBe(false);
  });
});

describe('photos on posts (migration 0011)', () => {
  let acct: string;
  const addPhoto = async (workspace = ws) => (await svc<{ id: string }>(
    `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, source, bytes, width, height)
     values ($1::uuid, 'ws/' || $1::text || '/originals/' || gen_random_uuid() || '/p.jpg', 'pending', 'image/jpeg', 'upload', 420000, 2048, 1536)
     returning id`, [workspace]))[0]!.id;
  const withPhotos = async (actor: string, media: string[], childOk = false, targets: unknown[] = [{ accountId: acct, postType: 'feed_image' }]) =>
    (await svc<{ id: string }>(
      `select create_post($1, $2, 'New stamps came in', $3, 'America/New_York', $4, $5::uuid[], $6) as id`,
      [actor, ws, inMinutes(90), JSON.stringify(targets), media, childOk]))[0]!.id;

  beforeAll(async () => {
    acct = await addAccount(OWNER, 'x', 'zip_photos');
  });

  it('attaches photos in the order picked', async () => {
    const [a, b] = [await addPhoto(), await addPhoto()];
    const post = await withPhotos(OWNER, [b!, a!]);
    expect(await svc(`select asset_id, position from post_media where post_id = $1 order by position`, [post]))
      .toEqual([{ asset_id: b, position: 0 }, { asset_id: a, position: 1 }]);
    expect(await svc(`select post_type from post_targets where post_id = $1`, [post])).toEqual([{ post_type: 'feed_image' }]);
  });

  it("refuses another business's photo, a repeated photo and more than 10", async () => {
    const theirs = await addPhoto(other);
    await expect(withPhotos(OWNER, [theirs])).rejects.toThrow(/unknown_photo/);
    const mine = await addPhoto();
    await expect(withPhotos(OWNER, [mine, mine])).rejects.toThrow(/unknown_photo/);
    await expect(withPhotos(OWNER, Array.from({ length: 11 }, () => mine))).rejects.toThrow(/too_many_photos/);
  });

  describe('photos on accounts Own Your Post publishes to itself (migration 0015)', () => {
    const autoAccount = async (platform: 'bluesky' | 'threads', id: string) => (await svc<{ id: string }>(
      `insert into social_accounts (workspace_id, platform, platform_account_id, handle, account_type, token_ref, publish_mode)
       values ($1, $2, $3, $3, 'business', 'vault:test', 'auto') returning id`, [ws, platform, id]))[0]!.id;
    const photo = async (o: { mime?: string; bytes?: number | null; width?: number; height?: number; alt?: string } = {}) => (await svc<{ id: string }>(
      `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, source, bytes, width, height, alt_text)
       values ($1::uuid, 'ws/' || $1::text || '/originals/' || gen_random_uuid() || '/p.jpg', 'pending', $2, 'upload', $3, $4, $5, $6)
       returning id`, [ws, o.mime ?? 'image/jpeg', o.bytes === undefined ? 420000 : o.bytes, o.width ?? 2048, o.height ?? 1536, o.alt ?? null]))[0]!.id;
    const target = async (post: string) => (await svc<{ post_type: string; media: Record<string, unknown>[]; overrides: Record<string, unknown> }>(
      `select post_type, media, overrides from post_targets where post_id = $1`, [post]))[0]!;
    let bsky: string;
    let threads: string;

    beforeAll(async () => {
      bsky = await autoAccount('bluesky', 'did:plc:zipauto');
      threads = await autoAccount('threads', 'zipauto_threads');
    });

    it('writes each photo into the target, in order, with its alt text', async () => {
      const [a, b] = [await photo({ alt: 'A stamp' }), await photo({ mime: 'image/png', width: 1080, height: 1350 })];
      const post = await withPhotos(OWNER, [a!, b!], false, [{ accountId: bsky, postType: 'text' }]);
      const t = await target(post);
      expect(t.post_type).toBe('feed_image');
      expect(t.media).toEqual([
        { assetId: a, specKey: 'original', url: '', mime: 'image/jpeg', width: 2048, height: 1536, bytes: 420000 },
        { assetId: b, specKey: 'original', url: '', mime: 'image/png', width: 1080, height: 1350, bytes: 420000 },
      ]);
      expect(t.overrides).toEqual({ altText: ['A stamp', ''] });
    });

    it('makes a Threads post with several photos a carousel, and one photo a photo post', async () => {
      expect((await target(await withPhotos(OWNER, [await photo(), await photo()], false, [{ accountId: threads }]))).post_type).toBe('carousel');
      expect((await target(await withPhotos(OWNER, [await photo()], false, [{ accountId: threads }]))).post_type).toBe('feed_image');
    });

    // Until migration 0019 a hand-posted photo post kept an empty list here, and pre-flight then said it
    // had no photo. It now carries the photo's details like any photo post; alt text stays off it.
    it('gives a hand-posted photo post its photo’s details, so pre-flight sees the photo', async () => {
      const id = await photo();
      const post = await withPhotos(OWNER, [id]);
      const t = await target(post);
      expect(t).toMatchObject({ post_type: 'feed_image', overrides: {} });
      expect((t.media as { assetId: string; url: string }[]).map((m) => [m.assetId, m.url])).toEqual([[id, '']]);
    });

    it('refuses what the platforms would not take', async () => {
      const on = (acct: string, media: string[]) => withPhotos(OWNER, media, false, [{ accountId: acct, postType: 'feed_image' }]);
      await expect(on(bsky, await Promise.all([1, 2, 3, 4, 5].map(() => photo())))).rejects.toThrow(/too_many_photos_bluesky/);
      await expect(on(threads, [await photo({ mime: 'image/webp' })])).rejects.toThrow(/photo_type_auto/);
      await expect(on(bsky, [await photo({ bytes: 1_000_001 })])).rejects.toThrow(/photo_too_big_auto/);
      await expect(on(bsky, [await photo({ bytes: null })])).rejects.toThrow(/photo_too_big_auto/);
      await expect(on(threads, [await photo({ width: 4000, height: 300 })])).rejects.toThrow(/photo_shape_auto/);
    });
  });

  it('where the business requires it, needs the child-consent tick and records who gave it', async () => {
    await svc(`update workspace_holds set require_child_consent = true where workspace_id = $1`, [ws]);
    const photo = await addPhoto();
    await expect(withPhotos(OWNER, [photo])).rejects.toThrow(/child_consent_needed/);
    await withPhotos(EDITOR, [photo], true);
    expect(await svc(`select child_consent_by, child_consent_at is not null as at from media_assets where id = $1`, [photo]))
      .toEqual([{ child_consent_by: EDITOR, at: true }]);
    await withPhotos(OWNER, [photo]); // already recorded for this photo
    await svc(`update workspace_holds set require_child_consent = false where workspace_id = $1`, [ws]);
  });

  it('still takes text posts with the old six arguments', async () => {
    const post = await createPost(OWNER, inMinutes(90), [{ accountId: acct, postType: 'text' }]);
    expect(await svc(`select count(*)::int as n from post_media where post_id = $1`, [post])).toEqual([{ n: 0 }]);
  });
});
