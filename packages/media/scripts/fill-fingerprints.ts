// Fills in the SHA-256 fingerprint of media rows saved before 2026-12-22, when uploads stored the word "pending".
// Read-only unless run with --apply. It never deletes or moves a file; a row it can't prove is left and listed.
//
//   SUPABASE_URL=… SUPABASE_SECRET_KEY=… npx tsx packages/media/scripts/fill-fingerprints.ts           (dry run)
//   SUPABASE_URL=… SUPABASE_SECRET_KEY=… npx tsx packages/media/scripts/fill-fingerprints.ts --apply   (writes)
//   Add --workspace=<id> to limit it to one business.
import { createClient } from '@supabase/supabase-js';
import { fillPendingFingerprints, type FillDeps, type PendingAsset } from '../src/fingerprint';
import { SupabaseObjectStore, type SupabaseBucket } from '../src/storage';

const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const secret = process.env.SUPABASE_SECRET_KEY;
if (!url || !secret) throw new Error('Set SUPABASE_URL and SUPABASE_SECRET_KEY.');
const apply = process.argv.includes('--apply');
const workspace = process.argv.find((a) => a.startsWith('--workspace='))?.slice('--workspace='.length);
const MAX_BYTES = 4 * 1024 * 1024 * 1024;

const db = createClient(url, secret, { auth: { persistSession: false } });
const store = new SupabaseObjectStore(db.storage.from('media') as unknown as SupabaseBucket);

const deps: FillDeps = {
  async pending(after, limit) {
    let q = db.from('media_assets').select('id, r2_key, bytes').eq('checksum_sha256', 'pending').order('id').limit(limit);
    if (workspace) q = q.eq('workspace_id', workspace);
    if (after) q = q.gt('id', after);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return (data ?? []) as PendingAsset[];
  },
  read: (key) => store.get(key),
  async save(id, sha256) {
    if (!apply) { console.log(`would save ${id} ${sha256}`); return true; }
    const { data, error } = await db.from('media_assets').update({ checksum_sha256: sha256 }).eq('id', id).eq('checksum_sha256', 'pending').select('id');
    if (error) throw new Error(error.message);
    return (data ?? []).length === 1;
  },
};

const report = await fillPendingFingerprints(deps, { maxBytes: MAX_BYTES });
console.log(`${apply ? 'Filled' : 'Would fill'} ${report.filled}. Left as they are: ${report.skipped.length}.`);
for (const s of report.skipped) console.log(`  ${s.id}: ${s.why}`);
