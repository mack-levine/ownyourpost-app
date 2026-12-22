import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A JPEG's first bytes, then padding: enough for the type check.
const FILE = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), Buffer.from('JFIF'), Buffer.alloc(990, 7)]);
const TICKET = { workspaceId: 'ws1', userId: 'u1', assetId: 'a1', key: 'ws/ws1/originals/a1/p.jpg', mime: 'image/jpeg', kind: 'image', bytes: FILE.length, method: 'single' };

const rows = new Map<string, Record<string, unknown>>();
const inserts: Record<string, unknown>[] = [];
const store = {
  calls: [] as string[],
  failRead: false,
  async head() { return { size: FILE.length }; },
  async get() {
    store.calls.push('get');
    if (store.failRead) { async function* bad() { yield FILE.subarray(0, 100); throw new Error('reset'); } return bad(); }
    async function* ok() { yield FILE.subarray(0, 300); yield FILE.subarray(300); } return ok();
  },
  async delete(key: string) { store.calls.push(`delete ${key}`); },
  async completeMultipartUpload() { store.calls.push('finalize'); },
};
const admin = {
  from(table: string) {
    const q = {
      filters: {} as Record<string, unknown>,
      select: () => q,
      eq: (c: string, v: unknown) => { q.filters[c] = v; return q; },
      async maybeSingle() { const r = rows.get(String(q.filters.id)); return { data: r && r.workspace_id === q.filters.workspace_id ? { id: r.id } : null, error: null }; },
      async insert(v: Record<string, unknown>) {
        if (table !== 'media_assets') return { error: null };
        if (rows.has(String(v.id))) return { error: { message: 'duplicate key', code: '23505' } };
        rows.set(String(v.id), v); inserts.push(v); return { error: null };
      },
    };
    return q;
  },
};

vi.mock('server-only', () => ({}));
vi.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: vi.fn() } }));
vi.mock('@/lib/supabase/admin', () => ({ adminClient: () => admin }));
vi.mock('@/lib/upload-ticket', () => ({ verifyTicket: () => TICKET }));
vi.mock('@/lib/media-server', async () => {
  const { NextResponse } = await import('next/server');
  return {
    guardMediaUpload: async () => ({ userId: 'u1', workspace: { org_id: 'o1' } }),
    jsonError: (status: number, error: string) => NextResponse.json({ error }, { status }),
    mediaStore: () => store,
    specKeysFor: () => [],
    uploadSecret: () => 'x'.repeat(32),
  };
});

const { POST } = await import('./route');
const call = async () => {
  const res = await POST(new Request('http://x/complete', { method: 'POST', body: JSON.stringify({ ticket: 't' }) }) as never, { params: Promise.resolve({ workspaceId: 'ws1' }) } as never);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => { rows.clear(); inserts.length = 0; store.calls = []; store.failRead = false; });

describe('upload complete', () => {
  it('saves the file’s real SHA-256 and size', async () => {
    expect(await call()).toEqual({ status: 200, body: { assetId: 'a1', renditions: 0, queued: false } });
    expect(inserts[0]).toMatchObject({ id: 'a1', checksum_sha256: createHash('sha256').update(FILE).digest('hex'), bytes: FILE.length });
  });

  it('answers a repeated call for a saved upload with success, without reading, finalizing or saving again', async () => {
    await call();
    store.calls = [];
    expect(await call()).toEqual({ status: 200, body: { assetId: 'a1', renditions: 0, queued: false } });
    expect(store.calls).toEqual([]);
    expect(inserts).toHaveLength(1);
  });

  it('answers success when another call saved it between the check and the save', async () => {
    const orig = admin.from.bind(admin);
    let checks = 0;
    admin.from = (table: string) => {
      const q = orig(table);
      const ms = q.maybeSingle;
      q.maybeSingle = async () => { checks += 1; if (checks === 1) { rows.set('a1', { id: 'a1', workspace_id: 'ws1' }); return { data: null, error: null }; } return ms(); };
      return q;
    };
    try {
      expect((await call()).status).toBe(200);
      expect(inserts).toHaveLength(0);
    } finally { admin.from = orig; }
  });

  it('a read that fails partway answers 502, keeps the file and saves nothing; the same ticket then completes', async () => {
    store.failRead = true;
    expect((await call()).status).toBe(502);
    expect(store.calls.some((c) => c.startsWith('delete'))).toBe(false);
    expect(inserts).toHaveLength(0);
    store.failRead = false;
    expect((await call()).status).toBe(200);
    expect(inserts).toHaveLength(1);
  });
});
