import type { PlatformCapabilities, PostType } from '@sentstamp/connectors';

// The platform's post type for one video: a Reel or Short first for a tall video, a regular video first
// otherwise. Stories are left out (they have no caption). Null where the platform takes no video.
export function videoPostType(caps: PlatformCapabilities, tall: boolean): PostType | null {
  const fits = caps.postTypes.filter((p) => p.type !== 'story' && p.media.min <= 1 && p.media.max >= 1 && p.media.specs.some((s) => s.kind === 'video'));
  const order: PostType[] = tall ? ['reel_short', 'video'] : ['video', 'reel_short'];
  for (const t of order) if (fits.some((p) => p.type === t)) return t;
  return fits[0]?.type ?? null;
}

/** Where Own Your Post publishes a video by itself: as a Reel on Instagram and Facebook, as a plain video elsewhere. */
export const AUTO_VIDEO: ReadonlySet<string> = new Set(['instagram', 'facebook_page', 'mastodon', 'bluesky', 'threads', 'telegram', 'discord', 'slack', 'youtube', 'pinterest', 'x', 'linkedin']);
const AUTO_REEL: ReadonlySet<string> = new Set(['instagram', 'facebook_page']);

// The post type for a video Own Your Post publishes by itself, for the composer and the API alike. Null where it
// can't. An automatic YouTube upload is a plain video (migration 0050); YouTube decides itself whether it is a Short.
export function autoVideoPostType(platform: string, caps: PlatformCapabilities, tall: boolean): PostType | null {
  if (!AUTO_VIDEO.has(platform)) return null;
  if (AUTO_REEL.has(platform)) return 'reel_short';
  return platform === 'youtube' ? 'video' : videoPostType(caps, tall);
}
