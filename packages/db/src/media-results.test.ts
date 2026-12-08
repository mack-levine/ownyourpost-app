// media_record_renditions (migration 0004): render job results land in media_renditions and media_assets.
import { beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createTestDb, type TestDb } from './testing';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const WS = '00000000-0000-4000-8000-0000000000a2';
const ASSET = '00000000-0000-4000-8000-0000000000a3';
const USER = '00000000-0000-4000-8000-0000000000a4';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
  await db.query(`insert into organizations (id, name) values ($1, 'Org')`, [ORG]);
  await db.query(`insert into workspaces (id, org_id, name, timezone) values ($1, $2, 'Pine Hill', 'America/New_York')`, [WS, ORG]);
  await db.query(`insert into media_assets (id, workspace_id, r2_key, checksum_sha256, mime, source) values ($1, $2, 'k', 'pending', 'video/mp4', 'upload')`, [ASSET, WS]);
  await db.query(`insert into media_renditions (asset_id, spec_key, status, fit) values ($1, 'tiktok.video.9x16', 'pending', 'blur_pad'), ($1, 'instagram.reel.9x16', 'pending', 'blur_pad')`, [ASSET]);
  await db.query(`insert into auth.users (id) values ($1)`, [USER]);
});

const result = {
  probe: { displayWidth: 1080, displayHeight: 1920, durationMs: 15000, videoCodec: 'h264' },
  error: null,
  renditions: [
    { spec_key: 'tiktok.video.9x16', r2_key: 'ws/asset/tiktok.mp4', status: 'ready', fit: 'blur_pad', error: null },
    { spec_key: 'instagram.reel.9x16', r2_key: null, status: 'failed', fit: 'blur_pad', error: 'render_failed: bad stream' },
  ],
  thumbnails: [{ key: 'ws/asset/cover-10.jpg', atMs: 1500 }],
};

describe('media_record_renditions', () => {
  it('marks each rendition ready or failed and fills the asset from the probe', async () => {
    await asService(db, (tx) => tx.query('select media_record_renditions($1, $2)', [ASSET, JSON.stringify(result)]));
    const r = (await db.query<{ spec_key: string; status: string; r2_key: string | null; error: string | null }>(
      'select spec_key, status, r2_key, error from media_renditions where asset_id = $1 order by spec_key', [ASSET])).rows;
    expect(r).toEqual([
      { spec_key: 'instagram.reel.9x16', status: 'failed', r2_key: null, error: 'render_failed: bad stream' },
      { spec_key: 'tiktok.video.9x16', status: 'ready', r2_key: 'ws/asset/tiktok.mp4', error: null },
    ]);
    const a = (await db.query<{ width: number; height: number; duration_ms: number; thumbnails: unknown }>(
      'select width, height, duration_ms, thumbnails from media_assets where id = $1', [ASSET])).rows[0];
    expect(a).toEqual({ width: 1080, height: 1920, duration_ms: 15000, thumbnails: result.thumbnails });
  });

  it('records a whole-asset failure as a quality flag', async () => {
    await asService(db, (tx) => tx.query('select media_record_renditions($1, $2)', [ASSET, JSON.stringify({ ...result, probe: null, error: 'probe_failed: x', thumbnails: [] })]));
    const a = (await db.query<{ quality_flags: string[]; width: number }>('select quality_flags, width from media_assets where id = $1', [ASSET])).rows[0];
    expect(a?.quality_flags).toEqual(['render_failed']);
    expect(a?.width).toBe(1080); // a failed re-run does not erase what an earlier probe found
  });

  it('refuses an unknown status and an unknown asset', async () => {
    const bad = { ...result, renditions: [{ ...result.renditions[0], status: 'done' }] };
    await expect(asService(db, (tx) => tx.query('select media_record_renditions($1, $2)', [ASSET, JSON.stringify(bad)]))).rejects.toThrow(/bad_rendition_status/);
    await expect(asService(db, (tx) => tx.query('select media_record_renditions($1, $2)', ['00000000-0000-4000-8000-0000000000ff', JSON.stringify(result)]))).rejects.toThrow(/media_asset_not_found/);
  });

  it('is service role only', async () => {
    await expect(asAnon(db, (tx) => tx.query('select media_record_renditions($1, $2)', [ASSET, '{}']))).rejects.toThrow(/permission denied/);
    await expect(asUser(db, USER, (tx) => tx.query('select media_record_renditions($1, $2)', [ASSET, '{}']))).rejects.toThrow(/permission denied/);
  });
});
