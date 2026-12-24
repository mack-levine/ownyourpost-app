import 'server-only';
import { signedMediaUrls } from './media-server';

/** `url` is empty for a video: previews show a play mark and need no link. */
export interface Thumb { url: string; video: boolean; more: number }
interface WithMedia { id: string; post_media?: { position: number; media_assets?: { r2_key: string; mime: string } | null }[] | null }

/** The select fragment that brings each post's photos and videos for a preview. */
export const POST_MEDIA_SELECT = 'post_media(position, media_assets(r2_key, mime))';

/**
 * The first photo (as a link) or video (no link) of each post, for the small previews on calendars and
 * lists. Call only with posts read through the signed-in person's own client, so row security has
 * already allowed them. One storage call for the lot.
 */
export async function firstMedia(posts: WithMedia[]): Promise<Map<string, Thumb>> {
  const first = new Map<string, { key: string; video: boolean; count: number }>();
  for (const p of posts) {
    const items = (p.post_media ?? []).filter((m) => m.media_assets).sort((a, b) => a.position - b.position);
    const m = items[0]?.media_assets;
    if (m) first.set(p.id, { key: m.r2_key, video: m.mime.startsWith('video/'), count: items.length });
  }
  const out = new Map<string, Thumb>();
  if (!first.size) return out;
  const urls = await signedMediaUrls([...new Set([...first.values()].filter((f) => !f.video).map((f) => f.key))]);
  for (const [id, f] of first) {
    const url = f.video ? '' : urls.get(f.key);
    if (url !== undefined) out.set(id, { url, video: f.video, more: f.count - 1 });
  }
  return out;
}
