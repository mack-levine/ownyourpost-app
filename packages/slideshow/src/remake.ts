import { formatFromReference } from './reference.ts';
import { pictureAllowed } from './pipeline.ts';
import type { Aspect, BrandBrief, ImageGenProvider, SlideshowDraft, SlideshowFormat } from './types.ts';

export function formatFromFoundPost(post: { caption: string; author: string; slideCount: number | null }): SlideshowFormat {
  const lines = Math.min(8, Math.max(4, post.slideCount ?? 5));
  const format = formatFromReference({
    caption: post.caption,
    note: `Remake the shape of a public post by ${post.author}. Keep the job of each line, not the words.`,
    imageCount: post.slideCount ?? 0,
  }, `found-${post.author}`.replace(/[^a-z0-9-]+/gi, '-').slice(0, 48).toLowerCase() || 'found-post');
  while (format.slides.length < lines) {
    format.slides.push({ role: 'point', guidance: 'One more concrete beat from the brief.', line: '{detail}' });
  }
  format.slides.splice(lines);
  if (format.slides[0]) format.slides[0].role = 'hook';
  return format;
}

/**
 * Redraws reference pictures into the brand's look. Refused for real-photos brands.
 * Slides past the reference set keep their color plate.
 */
export async function redrawSlides(
  draft: SlideshowDraft,
  sources: { bytes: Uint8Array; mime: string }[],
  brand: BrandBrief,
  images: ImageGenProvider | null,
  aspect: Aspect,
): Promise<SlideshowDraft> {
  if (!pictureAllowed(brand.imagePolicy, 'generated') || !images?.edit || !sources.length) return draft;
  const slides = [...draft.slides];
  for (let i = 0; i < slides.length && i < sources.length; i++) {
    const src = sources[i]!;
    const slide = slides[i]!;
    const style = brand.imagePolicy === 'illustrated'
      ? 'Redraw as a flat illustration with the same subject and framing. No letters, no watermark, no logo.'
      : 'Redraw as a photograph with the same subject and framing, in a consistent light. No letters, no watermark, no logo.';
    const child = brand.showsChildren ? '' : ' No people. No children.';
    try {
      const made = await images.edit(src.bytes, src.mime, `${style} Mood, without drawing the words: ${slide.text}.${child}`, aspect);
      slides[i] = { ...slide, image: { kind: 'bytes', bytes: made.bytes, mime: made.mime, credit: '', source: 'generated' } };
    } catch {
      draft.notes.push('One reference picture could not be redrawn. That slide kept its plate.');
    }
  }
  return { ...draft, slides };
}
