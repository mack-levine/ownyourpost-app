import 'server-only';
import { signedMediaUrls } from './media-server';

export interface Thumb { url: string; video: boolean; more: number }
interface WithMedia { id: string; post_media?: { position: number; media_assets?: { r2_key: string; mime: string } | null }[] | null }

/** The select fragment that brings each post's photos and videos for a preview. */
export const POST_MEDIA_SELECT = 'post_media(position, media_assets(r2_key, mime))';

/**
 * The first photo or video of each post, as a short-lived link, for the small previews on calendars and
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
  const urls = await signedMediaUrls([...new Set([...first.values()].map((f) => f.key))]);
  for (const [id, f] of first) {
    const url = urls.get(f.key);
    if (url) out.set(id, { url, video: f.video, more: f.count - 1 });
  }
  return out;
}
