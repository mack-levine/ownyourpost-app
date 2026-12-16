// Own Your Replies on a real Postgres (PGlite) with every migration: offers, tenancy, and the native reply worker with
// a fake transport. Fixed clock; nothing here touches a network.
import { randomUUID } from 'node:crypto';
import { asService, asUser, createTestDb, type TestDb } from '@sentstamp/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { receive, runOnce, type Rpc, DEFAULTS } from './native';
import { FakeReplyTransport } from './transport';
import { actorHash } from './meta-webhook';
import { commentWord } from './keyword';

const T0 = Date.UTC(2026, 11, 10, 12);
const KEY = 'test-actor-key';

interface Biz { org: string; ws: string; owner: string; editor: string; viewer: string; acct: string; igId: string; post: string; target: string }

async function setupDb() {
  const db = await createTestDb();
  await db.exec(`
    create table sim_clock (ms bigint not null);
    insert into sim_clock values (${T0});
    create or replace function engine_now() returns timestamptz language sql stable as $$ select engine_ts(ms) from sim_clock $$;
  `);
  const rpc: Rpc = async (fn, args) => {
    const keys = Object.keys(args);
    const values = keys.map((k) => { const v = args[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
    return asService(db, async (tx) => (await tx.query<Record<string, unknown>>(`select * from ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, values)).rows);
  };
  const sql = async <R = Record<string, unknown>>(q: string, p: unknown[] = []) => (await db.query<R>(q, p)).rows;
  const setClock = (ms: number) => db.query('update sim_clock set ms = $1', [ms]);
  return { db, rpc, sql, setClock };
}

async function business(sql: (q: string, p?: unknown[]) => Promise<unknown[]>, name: string, igId: string): Promise<Biz> {
  const b: Biz = { org: randomUUID(), ws: randomUUID(), owner: randomUUID(), editor: randomUUID(), viewer: randomUUID(), acct: randomUUID(), igId, post: randomUUID(), target: randomUUID() };
  await sql(`insert into auth.users (id, email) values ($1, $2), ($3, $4), ($5, $6)`, [b.owner, `o-${igId}@example.test`, b.editor, `e-${igId}@example.test`, b.viewer, `v-${igId}@example.test`]);
  await sql(`insert into organizations (id, name) values ($1, $2)`, [b.org, name]);
  await sql(`insert into workspaces (id, org_id, name, timezone) values ($1, $2, $3, 'America/New_York')`, [b.ws, b.org, name]);
  await sql(`insert into memberships (user_id, workspace_id, role) values ($1, $2, 'owner'), ($3, $2, 'editor'), ($4, $2, 'viewer')`, [b.owner, b.ws, b.editor, b.viewer]);
  await sql(`insert into social_accounts (id, workspace_id, platform, platform_account_id, handle, account_type, publish_mode, token_ref) values ($1, $2, 'instagram', $3, $4, 'business', 'auto', 'account_secrets:x')`, [b.acct, b.ws, igId, name.toLowerCase().replace(/\W/g, '')]);
  await sql(`insert into posts (id, workspace_id, author_kind, author_id, base_caption) values ($1, $2, 'user', $3, 'Comment MENU for the menu')`, [b.post, b.ws, b.owner]);
  await sql(`insert into post_targets (id, post_id, account_id, status, post_type, platform_post_id) values ($1, $2, $3, 'published', 'feed_image', $4)`, [b.target, b.post, b.acct, `9${igId}`]);
  return b;
}

const OFFER = { name: 'Cookie menu', title: "This week's cookie menu", body: 'Brown butter chocolate chip', resource_url: '', signup_text: "Email me Jack's Cookies pickup dates.", signup: true };

describe('Own Your Replies database and native worker', () => {
  let t: Awaited<ReturnType<typeof setupDb>>;
  let jack: Biz; let pine: Biz;

  const connect = async (b: Biz) => {
    const [r] = await t.rpc('replies_connection_begin', { p_actor: b.owner, p_workspace_id: b.ws, p_origin: 'http://localhost:4455', p_key_id: `oyrk_${b.igId}xxxxxxxx`, p_ciphertext: 'v1.sealed', p_brand: 'Brand', p_list: 'Club' }) as { replies_connection_begin: string }[];
    await t.rpc('replies_connection_confirm', { p_actor: b.owner, p_workspace_id: b.ws, p_connection_id: r!.replies_connection_begin });
    return r!.replies_connection_begin;
  };
  const saveNative = async (b: Biz, target = b.target, over: Record<string, unknown> = {}) => (await t.rpc('replies_campaign_save', {
    p_actor: b.editor, p_workspace_id: b.ws, p_target_id: target, p_mode: 'native', p_offer: OFFER, p_keyword: 'menu',
    p_reply_text: 'Here’s this week’s cookie menu 🍪 {offer_link}', p_expires_at: new Date(T0 + 14 * 86400e3).toISOString(), p_volume_cap: 500, ...over,
  }))[0] as { id: string; revision: number };
  const provisionAndApprove = async (b: Biz, c: { id: string; revision: number }) => {
    await t.rpc('replies_campaign_provisioned', { p_campaign_id: c.id, p_revision: c.revision, p_ref: 'oyrc_' + c.id.slice(0, 12), p_url: `http://localhost:4455/r/tok${c.id.replace(/-/g, '').slice(0, 20)}` });
    const [d] = await t.rpc('replies_native_digest_of', { p_actor: b.owner, p_workspace_id: b.ws, p_campaign_id: c.id }) as { replies_native_digest_of: string }[];
    await t.rpc('replies_campaign_approve', { p_actor: b.owner, p_workspace_id: b.ws, p_campaign_id: c.id, p_revision: c.revision, p_digest: d!.replies_native_digest_of });
  };
  const comment = (b: Biz, id: string, text: string, o: { actor?: string; media?: string; parent?: string | null; account?: string } = {}) => {
    const account = o.account ?? b.igId;
    const actor = o.actor ?? '555';
    return { account, comment: id, media: o.media ?? `9${b.igId}`, actorHash: actorHash(KEY, account, actor), parent: o.parent ?? null, word: commentWord(text), fromOwner: actor === account, createdAt: null };
  };
  const transport = () => { const f = new FakeReplyTransport(); f.createdAt = () => new Date(T0 + 180_000).toISOString(); return f; };
  const run = (f: FakeReplyTransport, owner = 'w1', s = DEFAULTS) => runOnce(t.rpc, f, owner, s);
  const dispatches = () => t.sql<{ status: string; reason: string | null; comment_id: string }>('select status, reason, comment_id from reply_dispatches order by id');
  const events = () => t.sql<{ comment_id: string; status: string; reason: string | null }>('select comment_id, status, reason from reply_comment_events order by id');

  beforeEach(async () => {
    t = await setupDb();
    jack = await business(t.sql, "Jack's Cookies", '1001');
    pine = await business(t.sql, 'Pine Hill Pottery', '2002');
    await connect(jack);
    await connect(pine);
    await t.setClock(T0 + 120_000);
  });

  it('a link offer is one per destination, and the other mode is refused until the first is archived', async () => {
    const [c] = await t.rpc('replies_campaign_save', { p_actor: jack.editor, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null }) as { id: string; revision: number }[];
    await expect(saveNative(jack)).rejects.toThrow(/other_mode/);
    await t.rpc('replies_campaign_provisioned', { p_campaign_id: c!.id, p_revision: 1, p_ref: 'oyrc_abcdefgh1234', p_url: 'http://localhost:4455/r/abcdefghijklmnopqrstu' });
    expect((await t.sql<{ status: string }>('select status from reply_campaigns where id = $1', [c!.id]))[0]!.status).toBe('active');
    // Saving the same words again changes nothing; new words make a new revision that needs a new link.
    const same = (await t.rpc('replies_campaign_save', { p_actor: jack.editor, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null }))[0] as { revision: number; status: string };
    expect([same.revision, same.status]).toEqual([1, 'active']);
    const edited = (await t.rpc('replies_campaign_save', { p_actor: jack.editor, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: { ...OFFER, body: 'New menu' }, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null }))[0] as { revision: number; status: string };
    expect([edited.revision, edited.status]).toEqual([2, 'draft']);
    await t.rpc('replies_campaign_set_status', { p_actor: jack.editor, p_workspace_id: jack.ws, p_campaign_id: c!.id, p_status: 'archived' });
    await expect(saveNative(jack)).resolves.toBeTruthy();
  });

  it('acceptance 3: another business\'s ids, a viewer, an unconnected business and the wrong platform are refused', async () => {
    await expect(t.rpc('replies_campaign_save', { p_actor: pine.owner, p_workspace_id: pine.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null })).rejects.toThrow(/unknown_target/);
    await expect(t.rpc('replies_campaign_save', { p_actor: pine.owner, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null })).rejects.toThrow(/not_allowed/);
    await expect(t.rpc('replies_campaign_save', { p_actor: jack.viewer, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null })).rejects.toThrow(/not_allowed/);
    const c = await saveNative(jack);
    await expect(t.rpc('replies_campaign_set_status', { p_actor: pine.owner, p_workspace_id: pine.ws, p_campaign_id: c.id, p_status: 'paused' })).rejects.toThrow(/unknown_campaign/);
    await expect(t.rpc('replies_native_digest_of', { p_actor: pine.owner, p_workspace_id: jack.ws, p_campaign_id: c.id })).rejects.toThrow(/not_allowed/);
    // An editor cannot approve; a viewer cannot pause.
    await t.rpc('replies_campaign_provisioned', { p_campaign_id: c.id, p_revision: 1, p_ref: 'oyrc_abcdefgh1234', p_url: 'http://localhost:4455/r/abcdefghijklmnopqrstu' });
    const [d] = await t.rpc('replies_native_digest_of', { p_actor: jack.owner, p_workspace_id: jack.ws, p_campaign_id: c.id }) as { replies_native_digest_of: string }[];
    await expect(t.rpc('replies_campaign_approve', { p_actor: jack.editor, p_workspace_id: jack.ws, p_campaign_id: c.id, p_revision: 1, p_digest: d!.replies_native_digest_of })).rejects.toThrow(/not_allowed/);
    await expect(t.rpc('replies_campaign_approve', { p_actor: jack.owner, p_workspace_id: jack.ws, p_campaign_id: c.id, p_revision: 1, p_digest: 'f'.repeat(64) })).rejects.toThrow(/changed/);
    await expect(t.rpc('replies_campaign_set_status', { p_actor: jack.viewer, p_workspace_id: jack.ws, p_campaign_id: c.id, p_status: 'paused' })).rejects.toThrow(/not_allowed/);
    // Row-level security: members read their own business's offers only; secrets, comments and replies never.
    const seen = await asUser(t.db, pine.viewer, async (tx) => (await tx.query('select id from reply_campaigns')).rows);
    expect(seen).toEqual([]);
    const own = await asUser(t.db, jack.viewer, async (tx) => (await tx.query('select id from reply_campaigns')).rows);
    expect(own).toHaveLength(1);
    await expect(asUser(t.db, jack.owner, (tx) => tx.query('select * from email_connection_secrets'))).rejects.toThrow();
    // Not connected: no offer. Not Instagram: no offer.
    await t.rpc('replies_connection_end', { p_actor: pine.owner, p_workspace_id: pine.ws, p_connection_id: (await t.sql<{ id: string }>('select id from email_connections where workspace_id = $1', [pine.ws]))[0]!.id });
    await expect(t.rpc('replies_campaign_save', { p_actor: pine.owner, p_workspace_id: pine.ws, p_target_id: pine.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null })).rejects.toThrow(/not_connected/);
    await t.sql(`update social_accounts set platform = 'x' where id = $1`, [jack.acct]);
    await expect(t.rpc('replies_campaign_save', { p_actor: jack.owner, p_workspace_id: jack.ws, p_target_id: jack.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null })).rejects.toThrow(/not_instagram/);
  });

  it('acceptance 4: the same comment 100 times at once gives one call, even after an edit, restart and post copy', async () => {
    const c = await saveNative(jack);
    await provisionAndApprove(jack, c);
    const e = comment(jack, '700001', ' MENU! ');
    const stored = await Promise.all(Array.from({ length: 100 }, () => receive(t.rpc, [e])));
    expect(stored.reduce((a, b) => a + b, 0)).toBe(1);
    const f = transport();
    await Promise.all([run(f, 'w1'), run(f, 'w2'), run(f, 'w3')]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.text).toMatch(/^Here’s this week’s cookie menu 🍪 http:\/\/localhost:4455\/r\//);
    // Edit the rule (new revision, approved again), restart workers, receive the same comment again.
    const c2 = await saveNative(jack, jack.target, { p_reply_text: 'Menu: {offer_link}' });
    await t.rpc('replies_campaign_provisioned', { p_campaign_id: c2.id, p_revision: c2.revision, p_ref: 'oyrc_newrev123456', p_url: 'http://localhost:4455/r/newrevisiontoken12345' });
    const [d] = await t.rpc('replies_native_digest_of', { p_actor: jack.owner, p_workspace_id: jack.ws, p_campaign_id: c2.id }) as { replies_native_digest_of: string }[];
    await t.rpc('replies_campaign_approve', { p_actor: jack.owner, p_workspace_id: jack.ws, p_campaign_id: c2.id, p_revision: c2.revision, p_digest: d!.replies_native_digest_of });
    await receive(t.rpc, [e]);
    await run(transport(), 'w9');
    expect(f.calls).toHaveLength(1);
    // A copy of the post: a new destination with its own offer. The original comment never sends twice, and a new
    // commenter on the copy needs the copy's own approval.
    const post2 = randomUUID(); const target2 = randomUUID();
    await t.sql(`insert into posts (id, workspace_id, author_kind, author_id, base_caption) values ($1, $2, 'user', $3, 'Copy')`, [post2, jack.ws, jack.owner]);
    await t.sql(`insert into post_targets (id, post_id, account_id, status, post_type, platform_post_id) values ($1, $2, $3, 'published', 'feed_image', '777')`, [target2, post2, jack.acct]);
    const f2 = transport();
    await receive(t.rpc, [comment(jack, '700002', 'menu', { media: '777', actor: '556' })]);
    await run(f2);
    expect(f2.calls).toHaveLength(0);
    expect((await events()).at(-1)!.reason).toBe('not a post with an automatic reply');
    const copy = await saveNative(jack, target2);
    await provisionAndApprove(jack, copy);
    await receive(t.rpc, [comment(jack, '700003', 'menu', { media: '777', actor: '556' })]);
    await run(f2);
    expect(f2.calls).toHaveLength(1);
  });

  it('acceptance 5: nothing is sent for own, nested, wrong-account, other-business, unrelated, unapproved, paused, link-mode or near-miss comments', async () => {
    const c = await saveNative(jack);
    const f = transport();
    // Unapproved revision first.
    await receive(t.rpc, [comment(jack, '800001', 'MENU')]);
    await run(f);
    await provisionAndApprove(jack, c);
    await receive(t.rpc, [
      comment(jack, '800002', 'MENU', { actor: jack.igId }),                // own comment
      comment(jack, '800003', 'MENU', { parent: '800000' }),                 // reply to a comment
      comment(jack, '800004', 'MENU', { account: '3003' }),                  // an account no business has
      comment(jack, '800005', 'MENU', { account: pine.igId, media: `9${pine.igId}` }), // another business, no offer there
      comment(jack, '800006', 'MENU', { media: '424242' }),                  // unrelated media
      comment(jack, '800007', 'menuboard'), comment(jack, '800008', 'no menu please'),
    ]);
    await run(f);
    expect(f.calls).toHaveLength(0);
    expect((await events()).map((e) => e.reason)).toEqual([
      'the reply is not approved', 'the account\'s own comment', 'a reply to a comment, not a comment on the post',
      'no business here uses that Instagram account', 'not a post with an automatic reply', 'not a post with an offer', 'not the keyword', 'not the keyword',
    ]);
    // Paused: nothing. Deleted post: nothing. Revoked permission: nothing. Link mode: nothing.
    await t.rpc('replies_campaign_set_status', { p_actor: jack.editor, p_workspace_id: jack.ws, p_campaign_id: c.id, p_status: 'paused' });
    await receive(t.rpc, [comment(jack, '800010', 'MENU', { actor: '9001' })]);
    await run(f);
    await t.rpc('replies_campaign_set_status', { p_actor: jack.owner, p_workspace_id: jack.ws, p_campaign_id: c.id, p_status: 'active' });
    await t.sql(`update social_accounts set status = 'revoked' where id = $1`, [jack.acct]);
    await receive(t.rpc, [comment(jack, '800011', 'MENU', { actor: '9002' })]);
    await run(f);
    await t.sql(`update social_accounts set status = 'active' where id = $1`, [jack.acct]);
    await t.sql(`update post_targets set status = 'cancelled' where id = $1`, [jack.target]);
    await receive(t.rpc, [comment(jack, '800012', 'MENU', { actor: '9003' })]);
    await run(f);
    expect(f.calls).toHaveLength(0);
    // A link-mode offer on Pine's post never replies.
    const [lc] = await t.rpc('replies_campaign_save', { p_actor: pine.owner, p_workspace_id: pine.ws, p_target_id: pine.target, p_mode: 'link', p_offer: OFFER, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null }) as { id: string }[];
    await t.rpc('replies_campaign_provisioned', { p_campaign_id: lc!.id, p_revision: 1, p_ref: 'oyrc_pinelink1234', p_url: 'http://localhost:4455/r/pinelinktoken12345678' });
    await receive(t.rpc, [comment(pine, '800013', 'MENU', { actor: '9004' })]);
    await run(f);
    expect(f.calls).toHaveLength(0);
    expect((await events()).slice(-4).map((e) => e.reason)).toEqual(['the offer is paused', 'the Instagram account needs to be connected again', 'not a post with an offer', 'not a post with an automatic reply']);
  });

  it('acceptance 6: a comment before the post id is known waits, never binds by URL, and is dropped if the id never comes', async () => {
    const c = await saveNative(jack);
    await provisionAndApprove(jack, c);
    await t.sql(`update post_targets set platform_post_id = 'container:55', status = 'platform_processing' where id = $1`, [jack.target]);
    const f = transport();
    await receive(t.rpc, [comment(jack, '900001', 'MENU', { media: '9' + jack.igId })]);
    await run(f);
    expect((await events())[0]!.status).toBe('quarantined');
    expect(f.calls).toHaveLength(0);
    // The engine confirms the final id: the waiting comment now matches.
    await t.sql(`update post_targets set platform_post_id = $2, status = 'published' where id = $1`, [jack.target, '9' + jack.igId]);
    await run(f);
    expect(f.calls).toHaveLength(1);
    // A second post that never resolves: its comment is dropped after the quarantine.
    await t.sql(`update post_targets set platform_post_id = 'container:66', status = 'platform_processing' where id = $1`, [jack.target]);
    await receive(t.rpc, [comment(jack, '900002', 'MENU', { media: '31337', actor: '777' })]);
    await run(f);
    expect((await events())[1]!.status).toBe('quarantined');
    await t.setClock(T0 + 120_000 + 31 * 60_000);
    await run(f);
    expect((await events())[1]).toMatchObject({ status: 'ignored', reason: 'not a post with an offer' });
    expect(f.calls).toHaveLength(1);
  });

  it('acceptance 7: budget across two workers, retryable refusal, revoked access, missing time, 7-day edge, unknown outcome and crash', async () => {
    const c = await saveNative(jack);
    await provisionAndApprove(jack, c);
    const f = transport();
    const small = { ...DEFAULTS, hourlyCap: 3 };
    await receive(t.rpc, Array.from({ length: 8 }, (_, i) => comment(jack, `60000${i}`, 'Menu', { actor: `40${i}` })));
    await Promise.all([run(f, 'a', small), run(f, 'b', small)]);
    expect(f.calls).toHaveLength(3);
    expect(new Set(f.calls.map((x) => x.commentId)).size).toBe(3);
    await t.setClock(T0 + 120_000 + 61 * 60_000);
    // A documented throttle: retried later, within budget, never twice at once.
    f.next = (_r, n) => (n === 4 ? { outcome: 'retry', reason: 'slow down', retryAfterSeconds: 120 } : { outcome: 'accepted', messageId: `m${n}` });
    await run(f, 'a', small);
    expect((await dispatches()).filter((d) => d.status === 'queued').length).toBeGreaterThanOrEqual(1);
    // Unknown outcome and a crash after the request left: both recorded as unknown, neither sent again.
    f.next = (_r, n) => { if (n === 7) throw new Error('crash'); return n === 8 ? { outcome: 'unknown', reason: 'timeout' } : { outcome: 'accepted', messageId: `m${n}` }; };
    await t.setClock(T0 + 120_000 + 125 * 60_000);
    await run(f, 'a', small);
    await run(f, 'a', small);
    const ds = await dispatches();
    const unknown = ds.filter((d) => d.status === 'unknown');
    expect(unknown.length).toBe(2);
    const before = f.calls.length;
    await t.setClock(T0 + 120_000 + 300 * 60_000);
    await run(f, 'a', { ...small, hourlyCap: 100 });
    expect(f.calls.length - before).toBe(ds.filter((d) => d.status === 'queued').length);
    // Once unknown, never called again.
    expect(f.calls.slice(before).filter((x) => unknown.some((u) => u.comment_id === x.commentId))).toHaveLength(0);
    // Every comment that was claimed is in exactly one final state, and no comment was accepted twice.
    const accepted = (await dispatches()).filter((d) => d.status === 'accepted').map((d) => d.comment_id);
    expect(new Set(accepted).size).toBe(accepted.length);
    // A worker that dies holding a lease: the reply becomes unknown, not re-sent.
    await receive(t.rpc, [comment(jack, '610001', 'MENU', { actor: '501' })]);
    const dead = transport();
    dead.send = async () => new Promise(() => {}); // never answers
    void run(dead, 'dead', small);
    await new Promise((r) => setTimeout(r, 300));
    await t.setClock(T0 + 120_000 + 310 * 60_000);
    const g = transport();
    await run(g, 'live', small);
    expect(g.calls).toHaveLength(0);
    expect((await dispatches()).at(-1)!.status).toBe('unknown');
    // Missing creation time: skipped with a reason.
    const nt = transport(); nt.createdAt = () => null;
    await receive(t.rpc, [comment(jack, '620001', 'MENU', { actor: '502' })]);
    await run(nt);
    expect((await events()).at(-1)!.reason).toBe('could not read when the comment was made');
    // The seven-day edge, minus the 30-minute margin: a comment 6 days, 23 hours and 40 minutes old is too close to send.
    const old = transport(); old.createdAt = () => new Date(T0 + 120_000 + 310 * 60_000 - (7 * 86400e3 - 20 * 60_000)).toISOString();
    await receive(t.rpc, [comment(jack, '630001', 'MENU', { actor: '503' })]);
    await run(old);
    expect((await events()).at(-1)!.reason).toBe('too old for a private reply');
    // Revoked: the connection ends with replies queued; none go.
    await receive(t.rpc, [comment(jack, '640001', 'MENU', { actor: '504' })]);
    await t.rpc('replies_match', { p_limit: 10, p_quarantine: '30 minutes', p_window: '7 days', p_margin: '30 minutes' }).catch(() => null);
    await run(transport(), 'x', { ...small, hourlyCap: 0 });
    const conn = (await t.sql<{ id: string }>('select id from email_connections where workspace_id = $1', [jack.ws]))[0]!.id;
    await t.rpc('replies_connection_end', { p_actor: jack.owner, p_workspace_id: jack.ws, p_connection_id: conn });
    const r = transport();
    await run(r, 'y', { ...small, hourlyCap: 100 });
    expect(r.calls).toHaveLength(0);
    expect((await dispatches()).at(-1)).toMatchObject({ status: 'skipped', reason: 'connection ended' });
    // The off switch stops claims entirely.
    await t.sql(`insert into engine_config (key, value) values ('replies.native_off', 'on')`);
    expect(await t.rpc('replies_claim', { p_owner: 'z', p_lease: '60 seconds', p_hourly: 100, p_limit: 10, p_window: '7 days', p_margin: '30 minutes' })).toEqual([]);
    // Ordinary publishing tables were never touched by any of this.
    expect((await t.sql<{ status: string }>('select status::text from post_targets where id = $1', [pine.target]))[0]!.status).toBe('published');
  });

  it('Meta data deletion: one account\'s comment and reply records go, its automatic reply pauses, others stay', async () => {
    const c = await saveNative(jack);
    await provisionAndApprove(jack, c);
    const p = await saveNative(pine);
    await provisionAndApprove(pine, p);
    await receive(t.rpc, [comment(jack, '800001', 'menu'), comment(pine, '800002', 'menu')]);
    const f = transport();
    await run(f);
    expect(f.calls).toHaveLength(2);
    const [r] = await t.rpc('replies_forget_account', { p_account_id: jack.acct }) as { replies_forget_account: number }[];
    expect(r!.replies_forget_account).toBe(2);
    expect((await events()).map((e) => e.comment_id)).toEqual(['800002']);
    expect((await dispatches()).map((d) => d.comment_id)).toEqual(['800002']);
    const status = async (id: string) => (await t.sql<{ status: string }>('select status from reply_campaigns where id = $1', [id]))[0]!.status;
    expect(await status(c.id)).toBe('paused');
    expect(await status(p.id)).toBe('active');
    // Not an Instagram account, or unknown: nothing to delete.
    const [z] = await t.rpc('replies_forget_account', { p_account_id: randomUUID() }) as { replies_forget_account: number }[];
    expect(z!.replies_forget_account).toBe(0);
  });

  it('the health view shows counts and reasons, never content', async () => {
    const c = await saveNative(jack);
    await provisionAndApprove(jack, c);
    await receive(t.rpc, [comment(jack, '650001', 'MENU', { actor: '601' })]);
    const f = transport(); f.next = () => ({ outcome: 'rejected', reason: 'Instagram refused the reply (10)' });
    await run(f);
    const [h] = await t.rpc('replies_health', { p_actor: jack.owner, p_workspace_id: jack.ws }) as { replies_health: Record<string, unknown> }[];
    expect(h!.replies_health).toMatchObject({ queued: 0, native_off: false, reasons: { 'Instagram refused the reply (10)': 1 } });
    expect(JSON.stringify(h)).not.toMatch(/MENU|cookie|601/);
    await expect(t.rpc('replies_health', { p_actor: pine.owner, p_workspace_id: jack.ws })).rejects.toThrow(/not_allowed/);
  });
});

export type { TestDb };
