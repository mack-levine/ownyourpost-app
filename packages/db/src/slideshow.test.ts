import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asUser, asService, createTestDb, type TestDb } from './testing.ts';

const OWNER = randomUUID();
const EDITOR = randomUUID();
const STRANGER = randomUUID();
let db: TestDb;
let ws: string;

async function svc<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
}
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function photo(alt = 'A mailbox at dusk') {
  const id = randomUUID();
  await svc(
    `insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, width, height, bytes, source, alt_text)
     values ($1, $2, $3, 'abc', 'image/jpeg', 1080, 1920, 180000, 'imported', $4)`,
    [id, ws, `${ws}/${id}.jpg`, alt],
  );
  return id;
}

async function slideshow() {
  const id = randomUUID();
  await svc(
    `insert into slideshows (id, workspace_id, format_name, title, caption, created_by)
     values ($1, $2, 'Bedtime list', 'Five rituals', 'A letter on the table.', $3)`,
    [id, ws, OWNER],
  );
  return id;
}

const schedule = (actor: string, show: string, account: string, media: string[], extra: Record<string, unknown> = {}, at: string | null = inMinutes(90)) =>
  svc<{ id: string }>(
    `select slideshow_schedule_post($1, $2, $3, 'A letter on the table.', $4, 'America/New_York', $5::jsonb, $6::uuid[], false) as id`,
    [actor, ws, show, at, JSON.stringify([{ accountId: account, ...extra }]), media],
  );

beforeAll(async () => {
  db = await createTestDb();
  await db.exec(`insert into auth.users (id, email) values
    ('${OWNER}', 'founder@example.test'), ('${EDITOR}', 'ed@example.test'), ('${STRANGER}', 's@example.test')`);
  ws = (await svc<{ id: string }>(`select create_workspace($1, null, 'Founder Co', 'Pine Hill Pottery', 'America/New_York', null) as id`, [OWNER]))[0]!.id;
  await svc(`insert into memberships (workspace_id, user_id, role) values ($1, $2, 'editor')`, [ws, EDITOR]);
});
afterAll(async () => db.close());

describe('slideshow schedule', () => {
  it('puts a hand-posted TikTok slideshow on the calendar and links it', async () => {
    const account = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'tiktok', 'pinehillpots') as id`, [OWNER, ws]))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    const post = (await schedule(OWNER, show, account, [asset]))[0]!.id;
    expect(await svc(`select status::text as s from posts where id = $1`, [post])).toEqual([{ s: 'scheduled' }]);
    const target = (await svc<{ post_type: string; n: number }>(
      `select post_type, jsonb_array_length(media) as n from post_targets where post_id = $1`, [post]))[0]!;
    expect(target).toEqual({ post_type: 'carousel', n: 1 });
    expect(await svc(`select post_id, status from slideshows where id = $1`, [show])).toEqual([{ post_id: post, status: 'scheduled' }]);
    expect((await svc<{ n: string }>(`select count(*)::text as n from post_media where post_id = $1`, [post]))[0]!.n).toBe('1');
  });

  it('sends a connected TikTok account an inbox draft only after consent, and does not label it', async () => {
    const account = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'tiktok', 'zipauto') as id`, [OWNER, ws]))[0]!.id;
    await svc(`select connect_tiktok_account($1, $2, $3, 'v1.sealed', now() + interval '1 day')`, [OWNER, ws, account]);
    const asset = await photo();
    const show = await slideshow();
    await expect(schedule(OWNER, show, account, [asset])).rejects.toThrow(/tiktok_consent/);
    const post = (await schedule(OWNER, show, account, [asset], { consentGiven: 'true', postMode: 'MEDIA_UPLOAD' }))[0]!.id;
    const row = (await svc<{ mode: string; consent: boolean; disclosure: unknown; media: unknown }>(
      `select overrides ->> 'tiktokPostMode' as mode, (overrides ->> 'consentGiven')::boolean as consent, disclosure, media
       from post_targets where post_id = $1`, [post]))[0]!;
    expect(row.mode).toBe('MEDIA_UPLOAD');
    expect(row.consent).toBe(true);
    expect(row.disclosure).toEqual({});
    expect(Array.isArray(row.media) ? row.media.length : 0).toBe(1);
  });

  it('refuses a direct post with no privacy choice, and an editor sending through TikTok', async () => {
    const account = (await svc<{ id: string }>(`select id from social_accounts where handle = 'zipauto'`))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    await expect(schedule(OWNER, show, account, [asset], { consentGiven: 'true', postMode: 'DIRECT_POST' })).rejects.toThrow(/tiktok_privacy/);
    const other = await slideshow();
    await expect(schedule(EDITOR, other, account, [asset], { consentGiven: 'true', postMode: 'MEDIA_UPLOAD' })).rejects.toThrow(/tiktok_owner/);
  });

  it('records a synthetic label only when the owner asked for one', async () => {
    const account = (await svc<{ id: string }>(`select id from social_accounts where handle = 'zipauto'`))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    const post = (await schedule(OWNER, show, account, [asset], { consentGiven: 'true', postMode: 'MEDIA_UPLOAD', disclosureAigc: 'true' }))[0]!.id;
    expect(await svc(`select disclosure from post_targets where post_id = $1`, [post])).toEqual([{ disclosure: { is_aigc: true } }]);
  });

  it('still requires a recorded yes when the business asks about children', async () => {
    await svc(`update workspace_holds set require_child_consent = true where workspace_id = $1`, [ws]);
    const account = (await svc<{ id: string }>(`select add_assisted_account($1, $2, 'instagram', 'pinehillpottery') as id`, [OWNER, ws]))[0]!.id;
    const asset = await photo('A stamp on an envelope');
    const show = await slideshow();
    await expect(schedule(OWNER, show, account, [asset])).rejects.toThrow(/child_consent_needed/);
    const post = (await svc<{ id: string }>(
      `select slideshow_schedule_post($1, $2, $3, 'A letter.', $4, 'America/New_York', $5::jsonb, $6::uuid[], true) as id`,
      [OWNER, ws, show, inMinutes(80), JSON.stringify([{ accountId: account }]), [asset]],
    ))[0]!.id;
    expect(post).toBeTruthy();
    const consent = (await svc<{ at: string | null }>(`select child_consent_at::text as at from media_assets where id = $1`, [asset]))[0]!.at;
    expect(consent).toBeTruthy();
    await svc(`update workspace_holds set require_child_consent = false where workspace_id = $1`, [ws]);
  });

  it('saves a new slide order in one step, and refuses a list that does not match the slides', async () => {
    const show = await slideshow();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const [i, id] of ids.entries()) {
      await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, $4, $5)`, [id, show, ws, i, `slide ${i}`]);
    }
    const save = (actor: string, list: unknown[]) => svc(`select slideshow_save_slides($1, $2, $3, $4::jsonb)`, [actor, ws, show, JSON.stringify(list)]);
    await save(EDITOR, [{ id: ids[2], text: 'now first' }, { id: ids[0], text: 'slide 0' }, { id: ids[1], text: 'slide 1', color: 'red' }]);
    expect(await svc(`select id, position, body, text_color from slideshow_slides where slideshow_id = $1 order by position`, [show])).toEqual([
      { id: ids[2], position: 0, body: 'now first', text_color: '#ffffff' },
      { id: ids[0], position: 1, body: 'slide 0', text_color: '#ffffff' },
      { id: ids[1], position: 2, body: 'slide 1', text_color: '#ffffff' },
    ]);
    await expect(save(EDITOR, [{ id: ids[0], text: 'x' }, { id: ids[1], text: 'y' }])).rejects.toThrow(/slides_changed/);
    await expect(save(EDITOR, [{ id: ids[0] }, { id: ids[0] }, { id: ids[1] }])).rejects.toThrow(/slides_changed/);
    await expect(save(STRANGER, [])).rejects.toThrow(/not_allowed/);
    expect((await svc<{ body: string }>(`select body from slideshow_slides where id = $1`, [ids[2]]))[0]!.body).toBe('now first');
  });

  it('refuses a schedule for a version that changed while it was drawn, and freezes a scheduled slideshow', async () => {
    const account = (await svc<{ id: string }>(`select id from social_accounts where handle = 'pinehillpots'`))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    const slide = randomUUID();
    await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, 0, 'one')`, [slide, show, ws]);
    const rev = (await svc<{ r: number }>(`select revision as r from slideshows where id = $1`, [show]))[0]!.r;
    await svc(`update slideshow_slides set body = 'edited while drawing' where id = $1`, [slide]);
    const at = (r: number) => svc(
      `select slideshow_schedule_post($1, $2, $3, 'A letter.', $4, 'America/New_York', $5::jsonb, $6::uuid[], false, $7) as id`,
      [OWNER, ws, show, inMinutes(90), JSON.stringify([{ accountId: account }]), [asset], r]);
    await expect(at(rev)).rejects.toThrow(/slideshow_changed/);
    const now = (await svc<{ r: number }>(`select revision as r from slideshows where id = $1`, [show]))[0]!.r;
    await at(now);
    await expect(svc(`update slideshow_slides set body = 'too late' where id = $1`, [slide])).rejects.toThrow(/already_scheduled/);
    await expect(svc(`update slideshows set caption = 'too late' where id = $1`, [show])).rejects.toThrow(/already_scheduled/);
    await expect(svc(`delete from slideshow_slides where id = $1`, [slide])).rejects.toThrow(/already_scheduled/);
  });

  it('refuses an agent edit made from an older read', async () => {
    const show = await slideshow();
    const slide = randomUUID();
    await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, 0, 'one')`, [slide, show, ws]);
    const rev = (await svc<{ r: number }>(`select revision as r from slideshows where id = $1`, [show]))[0]!.r;
    await svc(`update slideshow_slides set body = 'a person edited it' where id = $1`, [slide]);
    await expect(svc(`select slideshow_save_slides($1, $2, $3, $4::jsonb, null, null, null, $5)`,
      [EDITOR, ws, show, JSON.stringify([{ id: slide, text: 'agent text' }]), rev])).rejects.toThrow(/slides_changed/);
    expect((await svc<{ body: string }>(`select body from slideshow_slides where id = $1`, [slide]))[0]!.body).toBe('a person edited it');
  });

  it('keeps an agent reminder from becoming a post that goes out by itself', async () => {
    const account = (await svc<{ id: string }>(`select id from social_accounts where handle = 'zipauto'`))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    await expect(schedule(OWNER, show, account, [asset], { handOnly: 'true' })).rejects.toThrow(/account_posts_itself/);
  });

  it('saves the caption, tags and size with the slides in one step', async () => {
    const show = await slideshow();
    const slide = randomUUID();
    await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, 0, 'one')`, [slide, show, ws]);
    await svc(`select slideshow_save_slides($1, $2, $3, $4::jsonb, 'New caption', $5::text[], '4:5')`,
      [EDITOR, ws, show, JSON.stringify([{ id: slide, text: 'First slide now' }]), ['mail', 'kids']]);
    expect(await svc(`select caption, hashtags, aspect, title from slideshows where id = $1`, [show])).toEqual([
      { caption: 'New caption', hashtags: ['mail', 'kids'], aspect: '4:5', title: 'First slide now' },
    ]);
  });

  it('puts a picture on a slide only for the version the person was looking at', async () => {
    const show = await slideshow();
    const slide = randomUUID();
    const asset = await photo();
    await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, 0, 'one')`, [slide, show, ws]);
    const rev = (await svc<{ r: number }>(`select revision as r from slideshows where id = $1`, [show]))[0]!.r;
    const set = (r: number) => svc<{ r: number }>(`select slideshow_set_picture($1, $2, $3, $4, $5, 'upload', null, $6) as r`, [EDITOR, ws, show, slide, asset, r]);
    const next = (await set(rev))[0]!.r;
    expect(next).toBeGreaterThan(rev);
    await expect(set(rev)).rejects.toThrow(/slides_changed/);
    expect((await svc<{ a: string }>(`select media_asset_id as a from slideshow_slides where id = $1`, [slide]))[0]!.a).toBe(asset);
  });

  it('refuses to schedule while a slide or the caption has a blank, and makes no post', async () => {
    const account = (await svc<{ id: string }>(`select id from social_accounts where handle = 'pinehillpots'`))[0]!.id;
    const asset = await photo();
    const show = await slideshow();
    const slide = randomUUID();
    await svc(`insert into slideshow_slides (id, slideshow_id, workspace_id, position, body) values ($1, $2, $3, 0, '[Fill in: the size]')`, [slide, show, ws]);
    const before = (await svc<{ n: string }>(`select count(*)::text as n from posts`))[0]!.n;
    await expect(schedule(OWNER, show, account, [asset])).rejects.toThrow(/has_blanks/);
    await svc(`update slideshow_slides set body = ' ' || chr(8203) where id = $1`, [slide]);
    await expect(schedule(OWNER, show, account, [asset])).rejects.toThrow(/has_blanks/);
    await svc(`update slideshow_slides set body = 'A dozen.' where id = $1`, [slide]);
    await expect(svc(
      `select slideshow_schedule_post($1, $2, $3, 'Come in. [ fill in: hours]', $4, 'America/New_York', $5::jsonb, $6::uuid[], false)`,
      [OWNER, ws, show, inMinutes(90), JSON.stringify([{ accountId: account }]), [asset]])).rejects.toThrow(/has_blanks/);
    expect((await svc<{ n: string }>(`select count(*)::text as n from posts`))[0]!.n).toBe(before);
    await schedule(OWNER, show, account, [asset]);
  });

  it('is not callable by a signed-in client directly', async () => {
    await expect(asUser(db, OWNER, (tx) => tx.query(
      `select slideshow_schedule_post($1, $2, $3, 'x', null, 'UTC', '[]', '{}', false)`,
      [OWNER, ws, randomUUID()],
    ))).rejects.toThrow(/permission denied/);
  });
});
