import { writeSlideshow, imagePrompt, slideQuery } from './copy.ts';
import type { Aspect, BrandBrief, ImageGenProvider, ImagePolicy, SlideshowDraft, SlideshowFormat, StockProvider, TextProvider } from './types.ts';

export type PictureSource = 'plate' | 'upload' | 'unsplash' | 'pexels' | 'generated';

/** Which picture sources a brand rule allows. Uploads and color plates are always allowed. */
export function pictureAllowed(policy: ImagePolicy, source: PictureSource): boolean {
  if (source === 'plate' || source === 'upload') return true;
  if (source === 'generated') return policy !== 'real_photos';
  return policy !== 'illustrated';
}

export interface ComposeInput {
  brand: BrandBrief;
  format: SlideshowFormat;
  angle?: string;
  aspect?: Aspect;
  text?: TextProvider | null;
  stock?: StockProvider | null;
  images?: ImageGenProvider | null;
  /** When true, skip picture search and generation. The editor can swap pictures later. */
  platesOnly?: boolean;
}

/**
 * Writes the slideshow, then attaches a picture source each slide is allowed to use.
 * Real-photos brands never receive a generated picture. Illustrated brands never receive stock photos.
 */
export async function composeSlideshow(input: ComposeInput): Promise<SlideshowDraft> {
  const draft = await writeSlideshow(input.brand, input.format, input.angle ?? '', input.text ?? null);
  if (input.platesOnly) return draft;
  const aspect = input.aspect ?? '9:16';
  for (const slide of draft.slides) {
    try {
      if (input.brand.imagePolicy !== 'illustrated' && input.stock) {
        const hits = await input.stock.search(slideQuery(input.brand, slide), 1);
        const hit = hits[0];
        if (hit) {
          slide.image = { kind: 'remote', url: hit.url, credit: hit.credit, source: hit.source };
          continue;
        }
      }
      if (input.brand.imagePolicy !== 'real_photos' && input.images) {
        const made = await input.images.generate(imagePrompt(input.brand, slide, aspect), aspect);
        slide.image = { kind: 'bytes', bytes: made.bytes, mime: made.mime, credit: '', source: 'generated' };
      }
    } catch (e) {
      draft.notes.push(e instanceof Error ? e.message : 'A picture source did not answer. The slide kept its color plate.');
    }
  }
  return draft;
}
