import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../../packages/db/src/testing.ts';
import { sheetFile, TABLE_PARTS } from './export-parts';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => db.close());

describe('export parts', () => {
  it('names only tables and columns that exist, and the column each scope filters on', async () => {
    const scopeCol = { workspace: 'workspace_id', key: 'id', post: 'post_id', target: 'target_id', account: 'account_id', link: 'link_id' } as const;
    for (const p of TABLE_PARTS) {
      await expect(db.query(`select ${p.columns}, ${scopeCol[p.scope]} from ${p.table} order by ${p.order} limit 0`), `${p.file}`).resolves.toBeDefined();
    }
  });

  it('never lists a secret, a token or a password', () => {
    for (const p of TABLE_PARTS) {
      for (const col of p.columns.split(',').map((c) => c.trim())) {
        expect(col, `${p.file}: ${col}`).not.toMatch(/secret|token|cipher|_hash$|key_sha|password|p256dh|^auth$|endpoint|email/);
      }
      expect(['account_secrets', 'api_keys', 'webhook_endpoints', 'slideshow_model_keys', 'push_subscriptions', 'platform_apps', 'mastodon_apps', 'raw_api_responses']).not.toContain(p.table);
    }
  });

  it('gives every file its own path', () => {
    expect(new Set(TABLE_PARTS.map((p) => p.file)).size).toBe(TABLE_PARTS.length);
  });
});

describe('sent-posts spreadsheet file', () => {
  it('starts with one byte-order mark so Excel reads UTF-8, and keeps every page in order', () => {
    const f = sheetFile(['"Posted","Caption"\r\n', '"2026-12-21","Mack’s café ☕"\r\n']);
    expect(f.charCodeAt(0)).toBe(0xfeff);
    expect(f.slice(1)).toBe('"Posted","Caption"\r\n"2026-12-21","Mack’s café ☕"\r\n');
    expect(new TextEncoder().encode(f).subarray(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect(sheetFile([])).toBe('\uFEFF');
  });
});
