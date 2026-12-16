// Which published posts Own Your Post can delete from the platform itself, on an owner's click, and in what
// order. Everything else is deleted by the owner on the platform and only marked as removed here.
// Platform notes and the docs checked: docs/platforms/<platform>.md (2026-12-14).
import type { Platform } from './types';

/** Platforms whose delete call works with the scopes sign-in asks for today. */
export const DELETE_PLATFORMS: ReadonlySet<Platform> = new Set<Platform>([
  'bluesky', 'mastodon', 'x', 'facebook_page', 'pinterest', 'telegram', 'discord', 'slack', 'linkedin',
]);

/**
 * Whether this one post can be deleted through the API. A Facebook Reel (a bare video id), a Slack post with
 * files (recorded by file id) and a Telegram album (only its first photo would go) are left to the owner.
 */
export function canDeleteOnPlatform(platform: Platform, platformPostId: string | null | undefined, mediaCount = 0): boolean {
  if (!platformPostId || !DELETE_PLATFORMS.has(platform)) return false;
  if (platform === 'facebook_page') return /^\d+_\d+$/.test(platformPostId);
  if (platform === 'slack') return !platformPostId.startsWith('file:');
  if (platform === 'linkedin') return /^urn:li:(share|ugcPost):[0-9]+$/.test(platformPostId);
  if (platform === 'telegram') return mediaCount <= 1;
  return true;
}

/**
 * The ids to delete for one published target: every part of a thread (overrides.threadPosted, first part
 * first), last part first, so no reply is left pointing at a deleted post; the first part is the post's own id.
 */
export function deleteOrder(platformPostId: string, threadPosted: unknown): string[] {
  const parts = Array.isArray(threadPosted)
    ? threadPosted.map((p) => (p as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && !!id)
    : [];
  const ids = [...new Set([platformPostId, ...parts])];
  return [...ids.filter((id) => id !== platformPostId).reverse(), platformPostId];
}
