import type { SlideshowFormat } from './types.ts';

export interface ReferenceInput {
  caption: string;
  note: string;
  /** How many screenshots the owner uploaded. The structure does not need their pixels. */
  imageCount: number;
}

/**
 * Turns a caption the owner pasted into a format their brand can remake.
 * Screenshots are optional context for a text model; this function does not fetch a link.
 */
export function formatFromReference(input: ReferenceInput, id: string): SlideshowFormat {
  const lines = input.caption.split(/\n+/).map((l) => l.replace(/^[\s\d.)\-–—•]+/, '').trim()).filter((l) => l.length > 1);
  const blob = `${input.caption}\n${input.note}`.toLowerCase();
  const kind: SlideshowFormat['kind'] = /\bbefore\b/.test(blob) && /\bafter\b/.test(blob) ? 'before_after'
    : /^\s*\d+[. )/]/m.test(input.caption) || lines.length >= 5 ? 'listicle'
    : /\bhow to\b|\bstep\b/.test(blob) ? 'how_to'
    : /\bmyth\b|\bfact\b/.test(blob) ? 'myth'
    : 'story';
  const body = lines.length ? lines : [input.note.trim() || 'One specific claim from the reference.'];
  const slides = body.slice(0, 8).map((line, i) => ({
    role: (i === 0 ? 'hook' : i === body.length - 1 ? 'closer' : 'point') as SlideshowFormat['slides'][number]['role'],
    guidance: i === 0
      ? `Open the way the reference opens, about this brand. The reference hook was: ${line}`
      : `Same job as this reference line, new specifics: ${line}`,
    line: '{detail}',
  }));
  if (slides.length < 3) {
    while (slides.length < 3) {
      slides.push({ role: 'point', guidance: 'Add one concrete detail from the brand brief.', line: '{detail}' });
    }
  }
  const name = lines[0]?.slice(0, 60) || 'Reference format';
  return {
    id,
    name,
    niche: 'general',
    kind,
    summary: input.note.trim().slice(0, 180) || `Remade from a reference with ${input.imageCount} screenshot${input.imageCount === 1 ? '' : 's'}.`,
    slides,
  };
}

export function referenceVisionPrompt(caption: string, note: string): { system: string; user: string } {
  return {
    system: [
      'You describe the structure of a photo slideshow from screenshots and a caption.',
      'Do not copy the words. Return JSON only:',
      '{"name":"","kind":"listicle|story|before_after|tips|first_person|ranking|how_to|myth|countdown","summary":"","slides":[{"role":"hook|point|step|before|after|closer|plug","guidance":""}]}',
      'guidance tells a writer what job that slide does, in one sentence. 3 to 8 slides.',
    ].join('\n'),
    user: `Caption:\n${caption.slice(0, 2000)}\n\nOwner note:\n${note.slice(0, 500)}`,
  };
}
