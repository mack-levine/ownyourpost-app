// Migration 0051: Pinterest's app credentials, connecting a Pinterest account, what an automatic one carries, and
// the board and pick each Pin keeps.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
let db: TestDb;
let ws: string;
let pin: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const asset = async (mime: string, bytes = 400_000, durationMs: number | null = null) => (await svc<{ id: string }>(
  `insert into media_assets (workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, duration_ms, source)
   values ($1::uuid, 'ws/x/' || gen_random_uuid(), 'x', $2, 1000, 1500, $3, $4, 'upload') returning id`, [ws, mime, bytes, durationMs]))[0]!.id;
const create = async (target: Record<string, unknown>, media: string[]) => (await svc<{ id: string }>(
  `select create_post($1::uuid, $2::uuid, 'New glazes', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
  [OWNER, ws, JSON.stringify([{ accountId: pin, postType: 'pin', ...target }]), media]))[0]!.id;
const targetOf = async (postId: string) =>
  (await svc<{ post_type: string; overrides: Record<string, unknown> }>(`select post_type, overrides from post_targets where post_id = $1::uuid`, [postId]))[0]!;

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values ('${OWNER}', 'owner@example.test')`);
  await db.exec(`insert into engine_config (key, value) values ('operators', '${OWNER}') on conflict (key) do update set value = excluded.value`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  pin = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'pinterest'::platform, 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
});
afterAll(async () => db.close());

describe('Pinterest sign-in', () => {
  it('operators can save the app ID and secret', async () => {
    await svc(`select set_platform_app($1::uuid, 'pinterest', '1234567', 'v1.sealed')`, [OWNER]);
    expect((await svc<{ a: unknown }>(`select engine_platform_app('pinterest') as a`))[0]!.a).toMatchObject({ app_id: '1234567', secret_ciphertext: 'v1.sealed' });
    await expect(svc(`select set_platform_app($1::uuid, 'youtube', '1234567', 'v1.x')`, [OWNER])).rejects.toThrow('unknown_provider');
  });

  it('a Pinterest account connects and becomes automatic', async () => {
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.sealed')`, [OWNER, ws, pin]);
    expect((await svc<{ m: string }>(`select publish_mode as m from social_accounts where id = $1::uuid`, [pin]))[0]!.m).toBe('auto');
  });
});

describe('what an automatic Pinterest account carries', () => {
  it('one photo or one video, as a Pin', async () => {
    expect((await targetOf(await create({ boardId: '111' }, [await asset('image/png')]))).post_type).toBe('pin');
    expect((await targetOf(await create({ boardId: '111' }, [await asset('video/x-m4v', 40_000_000, 20_000)]))).post_type).toBe('pin');
    await expect(create({}, [await asset('image/jpeg'), await asset('image/jpeg')])).rejects.toThrow('one_pin_item');
    await expect(create({}, [await asset('image/webp')])).rejects.toThrow('photo_type_auto');
    await expect(create({}, [await asset('image/jpeg', 21_000_000)])).rejects.toThrow('photo_too_big_auto');
    await expect(create({}, [await asset('video/webm', 1000, 20_000)])).rejects.toThrow('video_type_auto');
    await expect(create({}, [await asset('video/mp4', 1000, 3_000)])).rejects.toThrow('video_length_pinterest');
  });

  it('keeps the board, title and link, and records the pick only with a board', async () => {
    const chosen = await targetOf(await create({ boardId: '111', title: `  ${'T'.repeat(120)} `, link: 'https://pinehill.example.test/glazes' }, [await asset('image/jpeg')]));
    expect(chosen.overrides).toMatchObject({ boardId: '111', title: 'T'.repeat(100), link: 'https://pinehill.example.test/glazes', consentGiven: true, altText: [''] });

    const unchosen = await targetOf(await create({ title: 'No board', link: 'https://pinehill.example.test' }, [await asset('image/jpeg')]));
    expect(unchosen.overrides).toEqual({ altText: [''] });

    const odd = await targetOf(await create({ boardId: '111 or 1=1', link: 'javascript:alert(1)' }, [await asset('image/jpeg')]));
    expect(odd.overrides).not.toHaveProperty('boardId');
    expect(odd.overrides).not.toHaveProperty('consentGiven');
  });

  it('a revised post takes the new board', async () => {
    const photo = await asset('image/jpeg');
    const postId = await create({ boardId: '111' }, [photo]);
    await svc(`select revise_post($1::uuid, $2::uuid, $3::uuid, 'New glazes', null, $4::jsonb, $5::uuid[], true)`,
      [OWNER, ws, postId, JSON.stringify([{ accountId: pin, postType: 'pin', boardId: '222' }]), [photo]]);
    expect((await targetOf(postId)).overrides).toMatchObject({ boardId: '222', consentGiven: true });
  });

  it('other platforms never get Pinterest choices', async () => {
    const mastodon = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'mastodon'::platform, 'pinehill@mastodon.social') as id`, [OWNER, ws]))[0]!.id;
    await svc(`select connect_account($1::uuid, $2::uuid, $3::uuid, 'v1.x')`, [OWNER, ws, mastodon]);
    const postId = (await svc<{ id: string }>(
      `select create_post($1::uuid, $2::uuid, 'Hi', null, 'America/New_York', $3::jsonb, $4::uuid[], true) as id`,
      [OWNER, ws, JSON.stringify([{ accountId: mastodon, boardId: '111' }]), [await asset('image/jpeg')]]))[0]!.id;
    expect((await targetOf(postId)).overrides).toEqual({ altText: [''] });
  });
});
