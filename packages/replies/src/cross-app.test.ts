// Own Your Post and Own Your Email together: the real Own Your Email server (in this process, in-memory database, a
// sending service that only records) and Own Your Post's client and database functions (PGlite). Loopback only.
//
// Needs a copy of the Own Your Email repository. Skipped unless REPLIES_EMAIL_REPO points at it:
//   REPLIES_EMAIL_REPO=../ownyouremail npx vitest run packages/replies/src/cross-app.test.ts
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { asService, createTestDb } from '@sentstamp/db/testing';
import { describe, expect, it } from 'vitest';
import { EmailClient, EmailError } from './email-client';

const REPO = process.env.REPLIES_EMAIL_REPO ? path.resolve(process.env.REPLIES_EMAIL_REPO) : '';
const load = (f: string) => import(pathToFileURL(path.join(REPO, f)).href);

describe.skipIf(!REPO)('Own Your Post with a real Own Your Email', () => {
  it('pairs, makes an offer, counts confirmed sign-ups, and keeps the last totals when Own Your Email is down', async () => {
    // ---- Own Your Email ----
    const [{ createApp }, { openDb }, audience] = await Promise.all([load('server/index.js'), load('server/db.js'), load('server/audience.js')]);
    const sent: unknown[] = [];
    const cfg = { port: 0, host: '127.0.0.1', publicUrl: 'http://127.0.0.1', secret: 'cross-app-test', isLocal: true, setupToken: 'setup', tickMs: 1e9, dbFile: ':memory:', trustProxy: false, dataDir: '' };
    const inst = createApp(cfg, { db: openDb(':memory:'), log: () => {}, providers: { fake: { send: async (_c: unknown, m: unknown) => { sent.push(m); return { id: 'x' }; } } } });
    const { app } = inst;
    const now = Date.now();
    const brand = app.db.insert(`INSERT INTO brands(slug, name, from_name, from_email, postal_address, provider, live, public_key, created_at) VALUES('jacks', 'Jack''s Cookies', 'Jack''s Cookies', 'hi@jacks.test', '1 Main St', 'fake', 0, 'pk_jacks', ?)`, now);
    const list = app.db.insert(`INSERT INTO lists(brand_id, name, created_at) VALUES(?, 'Cookie Club', ?)`, brand, now);
    const { profile } = audience.upsertProfile(app, brand, { email: 'already@example.test' }, { consent: true, source: 'test' });
    audience.addToList(app, brand, list, profile.id, { trigger: false });
    const { port } = await inst.start();
    const base = `http://127.0.0.1:${port}`;
    app.cfg.publicUrl = base; // offer links point at this server

    let cookie = ''; let csrf = '';
    const admin = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie, 'X-CSRF': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]!;
      const j = await r.json() as Record<string, unknown>; if (typeof j.csrf === 'string') csrf = j.csrf;
      return j;
    };
    await admin('POST', '/api/setup', { email: 'owner@example.test', password: 'a long password', setup_token: 'setup' });
    const code = (await admin('POST', `/api/admin/b/${brand}/replies/codes`, { list_id: list })).code as string;

    // ---- Own Your Post ----
    const db = await createTestDb();
    const ids = { org: randomUUID(), ws: randomUUID(), user: randomUUID(), acct: randomUUID(), post: randomUUID(), target: randomUUID() };
    await db.query('insert into auth.users (id, email) values ($1, $2)', [ids.user, 'owner@example.test']);
    await db.query('insert into organizations (id, name) values ($1, $2)', [ids.org, "Jack's Cookies"]);
    await db.query(`insert into workspaces (id, org_id, name, timezone) values ($1, $2, 'Jack''s Cookies', 'UTC')`, [ids.ws, ids.org]);
    await db.query(`insert into memberships (user_id, workspace_id, role) values ($1, $2, 'owner')`, [ids.user, ids.ws]);
    await db.query(`insert into social_accounts (id, workspace_id, platform, platform_account_id, handle, account_type, publish_mode, token_ref) values ($1, $2, 'instagram', '1001', 'jacks', 'business', 'auto', 'account_secrets:x')`, [ids.acct, ids.ws]);
    await db.query(`insert into posts (id, workspace_id, author_kind, author_id, base_caption) values ($1, $2, 'user', $3, 'Comment MENU')`, [ids.post, ids.ws, ids.user]);
    await db.query(`insert into post_targets (id, post_id, account_id, status, post_type) values ($1, $2, $3, 'scheduled', 'feed_image')`, [ids.target, ids.post, ids.acct]);
    const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
      const keys = Object.keys(args);
      const values = keys.map((k) => { const v = args[k]; return v !== null && typeof v === 'object' ? JSON.stringify(v) : v; });
      return asService(db, async (tx) => (await tx.query<{ v: T }>(`select to_jsonb(${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})) as v`, values)).rows[0]!.v);
    };

    const client = new EmailClient({ trusted: [base], sleep: async () => {} });
    const g = await client.pair(base, code, { origin: 'http://localhost:3111', workspaceId: ids.ws, workspaceName: "Jack's Cookies" });
    expect(g).toMatchObject({ status: 'pending', brand: { name: "Jack's Cookies" }, list: { name: 'Cookie Club' } });
    const conn = await rpc<string>('replies_connection_begin', { p_actor: ids.user, p_workspace_id: ids.ws, p_origin: base, p_key_id: g.keyId, p_ciphertext: 'v1.sealed-in-app', p_brand: g.brand.name, p_list: g.list.name });
    expect((await client.confirm(g)).status).toBe('active');
    await rpc('replies_connection_confirm', { p_actor: ids.user, p_workspace_id: ids.ws, p_connection_id: conn });

    const offer = { name: 'Cookie menu', title: "This week's cookie menu", body: 'Brown butter chocolate chip', resource_url: '', signup_text: "Email me Jack's Cookies pickup dates.", signup: true };
    const c = await rpc<{ id: string; revision: number }>('replies_campaign_save', { p_actor: ids.user, p_workspace_id: ids.ws, p_target_id: ids.target, p_mode: 'link', p_offer: offer, p_keyword: null, p_reply_text: null, p_expires_at: null, p_volume_cap: null });
    const input = { destinationId: ids.target, revision: c.revision, idempotencyKey: `${c.id}:r${c.revision}`, name: offer.name, offer };
    const made = await client.provision(g, input);
    const again = await client.provision(g, input); // a retry after a lost answer gets the same campaign and link
    expect(again.campaign).toEqual(made.campaign);
    expect(await rpc('replies_campaign_provisioned', { p_campaign_id: c.id, p_revision: c.revision, p_ref: made.campaign.ref, p_url: made.campaign.offer_url })).toBe(true);

    // Two people sign up from the offer page and press the button in the confirmation email.
    const token = new URL(made.campaign.offer_url).pathname.split('/').pop()!;
    for (const email of ['new@example.test', 'already@example.test']) {
      const r = await fetch(`${base}/r/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, agree: 'yes' }).toString() });
      expect(await r.text()).toMatch(/Check your inbox/);
      const m = app.db.all(`SELECT text FROM messages WHERE kind = 'confirm' AND to_email = ? ORDER BY id DESC`, email)[0] as { text: string };
      const rc = /\/rc\/([A-Za-z0-9_-]+)/.exec(m.text)![1];
      expect(await (await fetch(`${base}/rc/${rc}`, { method: 'POST' })).text()).toMatch(/signed up/);
    }
    const { summary } = await client.read(g, made.campaign.ref);
    expect(summary).toMatchObject({ new_confirmed: 1, returning_confirmed: 1, waiting_for_confirmation: 0 });
    await rpc('replies_campaign_summary_save', { p_campaign_id: c.id, p_summary: summary, p_as_of: summary.as_of, p_error: null });
    expect(sent).toEqual([]); // test mode: confirmation emails go to the Outbox only

    // Own Your Email goes down: the read fails as "unreachable"; Own Your Post keeps the last totals and says why.
    await inst.stop();
    const down = await client.read(g, made.campaign.ref).catch((e: unknown) => e);
    expect(down).toBeInstanceOf(EmailError);
    expect((down as EmailError).kind).toBe('unreachable');
    await rpc('replies_campaign_summary_save', { p_campaign_id: c.id, p_summary: null, p_as_of: null, p_error: 'Own Your Email did not answer.' });
    const [row] = (await db.query<{ summary: { new_confirmed: number }; summary_error: string }>('select summary, summary_error from reply_campaigns where id = $1', [c.id])).rows;
    expect(row).toMatchObject({ summary: { new_confirmed: 1, returning_confirmed: 1 }, summary_error: 'Own Your Email did not answer.' });
  }, 60_000);
});
