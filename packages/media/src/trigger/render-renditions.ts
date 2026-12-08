// Trigger.dev v4 task. Not run yet (no Trigger.dev account); it must typecheck only.
// Renders every requested spec, then writes the results through media_record_renditions (migration 0004).
import { createClient } from '@supabase/supabase-js';
import { task } from '@trigger.dev/sdk';
import { z } from 'zod';
import { processAsset, type ProcessResult } from '../pipeline';
import { R2ObjectStore } from '../storage';

export const renderRenditionsPayload = z.object({
  workspaceId: z.string().min(1),
  assetId: z.string().min(1),
  originalKey: z.string().min(1),
  specKeys: z.array(z.string().min(1)).min(1),
  fit: z.enum(['blur_pad', 'smart_crop', 'none']),
});

export type RenderRenditionsPayload = z.infer<typeof renderRenditionsPayload>;

/** Arguments for media_record_renditions; the error is flattened to text. */
export function recordArgs(assetId: string, r: ProcessResult) {
  return {
    p_asset_id: assetId,
    p_result: {
      probe: r.probe,
      error: r.error ? `${r.error.code}: ${r.error.message}` : null,
      renditions: r.renditions.map(({ spec_key, r2_key, status, fit, error }) => ({ spec_key, r2_key, status, fit, error })),
      thumbnails: r.thumbnails,
    },
  };
}

export const renderRenditions = task({
  id: 'render-renditions',
  maxDuration: 3600,
  retry: { maxAttempts: 2 },
  run: async (payload: RenderRenditionsPayload) => {
    const input = renderRenditionsPayload.parse(payload);
    const result = await processAsset({ ...input, store: R2ObjectStore.fromEnv() });
    const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set for the render job');
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await db.rpc('media_record_renditions', recordArgs(input.assetId, result));
    if (error) throw new Error(`media_record_renditions: ${error.message}`);
    return { ready: result.renditions.filter((r) => r.status === 'ready').length, failed: result.renditions.filter((r) => r.status === 'failed').length };
  },
});
