import type { PlatformCapabilities, PostType } from '@sentstamp/connectors';

// The platform's post type for one video: a Reel or Short first for a tall video, a regular video first
// otherwise. Stories are left out (they have no caption). Null where the platform takes no video.
export function videoPostType(caps: PlatformCapabilities, tall: boolean): PostType | null {
  const fits = caps.postTypes.filter((p) => p.type !== 'story' && p.media.min <= 1 && p.media.max >= 1 && p.media.specs.some((s) => s.kind === 'video'));
  const order: PostType[] = tall ? ['reel_short', 'video'] : ['video', 'reel_short'];
  for (const t of order) if (fits.some((p) => p.type === t)) return t;
  return fits[0]?.type ?? null;
}
