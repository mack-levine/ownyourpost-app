// What a post carried, from the files it went out with (post_targets.media).
/** 'video' if any file is a video, else 'image' if any is a picture, else null. */
export function mediaOf(media: unknown): 'video' | 'image' | null {
  const mimes = Array.isArray(media) ? media.map((m) => (m && typeof m === 'object' && typeof (m as { mime?: unknown }).mime === 'string' ? (m as { mime: string }).mime : '')) : [];
  if (mimes.some((m) => m.startsWith('video/'))) return 'video';
  if (mimes.some((m) => m.startsWith('image/'))) return 'image';
  return null;
}
