import { describe, expect, it } from 'vitest';
import { recordArgs } from './render-renditions';

describe('recordArgs', () => {
  it('shapes a pipeline result the way media_record_renditions reads it', () => {
    const args = recordArgs('asset-1', {
      probe: null,
      error: { code: 'ffprobe_failed', message: 'not a video' },
      renditions: [{ asset_id: 'asset-1', spec_key: 'x.video', r2_key: null, status: 'failed', fit: 'blur_pad', error: 'ffprobe_failed: not a video' }],
      thumbnails: [],
    });
    expect(args).toEqual({
      p_asset_id: 'asset-1',
      p_result: {
        probe: null, error: 'ffprobe_failed: not a video', thumbnails: [],
        renditions: [{ spec_key: 'x.video', r2_key: null, status: 'failed', fit: 'blur_pad', error: 'ffprobe_failed: not a video' }],
      },
    });
  });
});
