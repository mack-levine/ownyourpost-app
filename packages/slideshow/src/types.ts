// Slideshow Studio domain types. This package has no Next.js, database or account code,
// so it can move out of Own Your Post later and keep the same inputs and outputs.

export type ImagePolicy = 'real_photos' | 'illustrated' | 'generated_ok';
export type PlugMode = 'none' | 'caption' | 'end_slide' | 'both';
export type Aspect = '9:16' | '4:5';
export type TextStyle = 'outline' | 'shadow' | 'plain';
export type TextAlign = 'left' | 'center';

export interface BrandBrief {
  productName: string;
  productUrl: string;
  description: string;
  voice: string;
  audience: string;
  niche: string;
  imagePolicy: ImagePolicy;
  imageKeywords: string[];
  plugMode: PlugMode;
  /** When false, copy and picture prompts must not depict a child. */
  showsChildren: boolean;
  extraBanned: string[];
}

export interface FormatSlide {
  role: 'hook' | 'point' | 'step' | 'before' | 'after' | 'closer' | 'plug';
  /** What the text model is asked to do for this slide. */
  guidance: string;
  /** Example line. Slots: {detail} {audience}. The offline writer uses it only when `plain` is set or it is just {detail}. */
  line: string;
  /** The line is advice or a heading and claims nothing about the business or anyone's experience. Otherwise the offline writer leaves a blank. */
  plain?: boolean;
}

export interface SlideshowFormat {
  id: string;
  name: string;
  niche: string;
  kind: 'listicle' | 'story' | 'before_after' | 'tips' | 'first_person' | 'ranking' | 'how_to' | 'myth' | 'countdown';
  summary: string;
  slides: FormatSlide[];
}

export interface SlideDraft {
  role: string;
  text: string;
  style: TextStyle;
  color: string;
  align: TextAlign;
  /** Vertical position of the text block, 0–100, from the top of the slide. */
  y: number;
  /** How much to darken the picture under the words, 0–70. */
  darken: number;
  plateFrom: string;
  plateTo: string;
  image?: SlideImage;
}

export type SlideImage =
  | { kind: 'plate' }
  | { kind: 'remote'; url: string; credit: string; source: 'unsplash' | 'pexels' }
  | { kind: 'bytes'; bytes: Uint8Array; mime: string; credit: string; source: 'generated' | 'upload' };

export interface SlideshowDraft {
  formatId: string;
  formatName: string;
  title: string;
  hook: string;
  caption: string;
  hashtags: string[];
  slides: SlideDraft[];
  writer: 'model' | 'local';
  notes: string[];
}

export interface StockPhoto {
  source: 'unsplash' | 'pexels';
  url: string;
  thumbUrl: string;
  credit: string;
  width: number;
  height: number;
}

export interface TextRequest {
  system: string;
  user: string;
  images?: { mediaType: string; base64: string }[];
}

/** A text model. Swap the implementation; callers only see this shape. */
export interface TextProvider {
  readonly id: string;
  complete(req: TextRequest): Promise<string>;
}

export interface StockProvider {
  readonly id: 'unsplash' | 'pexels';
  search(query: string, count: number): Promise<StockPhoto[]>;
}

export interface ImageGenProvider {
  readonly id: string;
  generate(prompt: string, aspect: Aspect): Promise<{ bytes: Uint8Array; mime: string }>;
  /** Image-to-image. Omitted by providers that cannot edit. Real-photos brands must not call it. */
  edit?(source: Uint8Array, mime: string, prompt: string, aspect: Aspect): Promise<{ bytes: Uint8Array; mime: string }>;
}

export interface LibraryPhoto {
  id: string;
  alt: string;
  tags: string[];
}

export const ASPECT_SIZE: Record<Aspect, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '4:5': { width: 1080, height: 1350 },
};

export const NICHES = [
  { id: 'parenting', label: 'Stories for parents' },
  { id: 'bakery', label: 'Bakery and local food' },
  { id: 'fantasy', label: 'Fantasy sports' },
  { id: 'building', label: 'Building in public' },
  { id: 'general', label: 'General' },
] as const;

export type NicheId = (typeof NICHES)[number]['id'];
