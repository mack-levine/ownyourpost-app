// Migration 0063: a waitlist, and no new accounts while engine_config 'signups' = 'waitlist'.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing.ts';

const OPERATOR = randomUUID();
const MEMBER = randomUUID();
let db: TestDb;

const svc = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  asService(db, async (tx) => (await tx.query<T>(sql, params)).rows);
const one = async <T = unknown>(sql: string, params: unknown[] = []) => (await svc<{ v: T }>(sql, params))[0]!.v;
const newUser = (email: string | null) => db.query(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), email]);
const join = (name: string, email: string, platforms: string[] = [], businesses: string | null = null) =>
  one<string>(`select join_waitlist($1, $2, $3, $4) as v`, [name, email, platforms, businesses]);

beforeAll(async () => {
  db = await createTestDb();
  await db.query(`insert into auth.users (id, email) values ($1, 'mack@example.test'), ($2, 'member@example.test')`, [OPERATOR, MEMBER]);
  await db.query(`insert into engine_config (key, value) values ('operators', $1)`, [OPERATOR]);
});
afterAll(async () => db.close());

describe('closed sign-ups', () => {
  it('stays open when nothing is set, so other copies of the app are not closed by the migration', async () => {
    expect(await one<boolean>(`select signups_closed() as v`)).toBe(false);
    await expect(newUser('first@example.test')).resolves.toBeTruthy();
  });

  it('blocks every new account once set to waitlist, by email, phone or anonymous', async () => {
    await db.query(`insert into engine_config (key, value) values ('signups', 'waitlist')`);
    expect(await one<boolean>(`select signups_closed() as v`)).toBe(true);
    await expect(newUser('stranger@example.test')).rejects.toThrow(/signups_closed/);
    await expect(newUser(null)).rejects.toThrow(/signups_closed/);
  });

  it('leaves existing accounts alone: the check runs on new rows only, never on sign-in', async () => {
    const def = (await db.query<{ d: string }>(`select pg_get_triggerdef(oid) as d from pg_trigger where tgname = 'block_closed_signups'`)).rows[0]!.d;
    expect(def).toMatch(/BEFORE INSERT ON auth\.users/);
    expect(def).not.toMatch(/UPDATE|DELETE/);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from auth.users where id in ($1, $2)`, [OPERATOR, MEMBER])).rows[0]!.n).toBe(2);
  });

  it('lets an address in only after the operator allows it, in any letter case', async () => {
    await expect(svc(`select allow_signup($1, 'x@example.test')`, [MEMBER])).rejects.toThrow(/not_allowed/);
    await expect(svc(`select allow_signup($1, 'not an email')`, [OPERATOR])).rejects.toThrow(/bad_email/);
    await svc(`select allow_signup($1, ' Friend@Example.test ')`, [OPERATOR]);
    await svc(`select allow_signup($1, 'friend@example.test')`, [OPERATOR]); // once only
    await svc(`select allow_signup($1, 'second@example.test')`, [OPERATOR]);
    expect(await one<string>(`select value as v from engine_config where key = 'signup_allow'`)).toBe('friend@example.test,second@example.test');
    await expect(newUser('FRIEND@example.test')).resolves.toBeTruthy();
    await expect(newUser('second@example.test')).resolves.toBeTruthy();
    await expect(newUser('third@example.test')).rejects.toThrow(/signups_closed/);
  });

  it('opens again when the setting goes back to open', async () => {
    await db.query(`update engine_config set value = 'open' where key = 'signups'`);
    await expect(newUser('later@example.test')).resolves.toBeTruthy();
    await db.query(`update engine_config set value = 'waitlist' where key = 'signups'`);
  });
});

describe('waitlist', () => {
  it('adds a person once; a second join with the same address changes nothing', async () => {
    expect(await join('Dana', 'Dana@Example.test', ['bluesky', 'x'], 'A bakery and a dog walking business')).toBe('added');
    expect(await join('Someone else', 'dana@example.test', [], 'overwrite')).toBe('already');
    const rows = await svc<{ name: string; email: string; platforms: string[]; businesses: string }>(`select name, email, platforms, businesses from waitlist`);
    expect(rows).toEqual([{ name: 'Dana', email: 'dana@example.test', platforms: ['bluesky', 'x'], businesses: 'A bakery and a dog walking business' }]);
  });

  it('rejects bad input', async () => {
    await expect(join('', 'a@example.test')).rejects.toThrow();
    await expect(join('Ann', 'not-an-email')).rejects.toThrow();
    await expect(join('Ann', 'b@example.test', [], 'x'.repeat(501))).rejects.toThrow();
  });

  it('marks the entry when the operator lets that person in', async () => {
    await svc(`select allow_signup($1, 'dana@example.test')`, [OPERATOR]);
    expect(await one<boolean>(`select let_in_at is not null as v from waitlist where email = 'dana@example.test'`)).toBe(true);
  });

  it('is invisible and unwritable with the public key or a signed-in user', async () => {
    await expect(asAnon(db, (tx) => tx.query(`select * from waitlist`))).rejects.toThrow();
    await expect(asAnon(db, (tx) => tx.query(`insert into waitlist (name, email) values ('x', 'x@example.test')`))).rejects.toThrow();
    await expect(asUser(db, MEMBER, (tx) => tx.query(`select * from waitlist`))).rejects.toThrow();
    await expect(asAnon(db, (tx) => tx.query(`select join_waitlist('x', 'y@example.test', '{}', null)`))).rejects.toThrow();
    await expect(asUser(db, OPERATOR, (tx) => tx.query(`select allow_signup($1, 'z@example.test')`, [OPERATOR]))).rejects.toThrow();
  });

  it('says busy after 60 joins in an hour from everyone together', async () => {
    let last = '';
    for (let i = 0; i < 61; i++) last = await join('Flood', `flood${i}@example.test`);
    expect(last).toBe('busy');
  });
});
