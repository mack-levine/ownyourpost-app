/**
 * A blank is text like "[Fill in: how someone gets one]". The offline writer leaves one wherever the brief
 * does not hold the fact, instead of making a line up. A slideshow with a blank left cannot be scheduled:
 * the app checks with hasBlank, and the database checks the same pattern (migration 0037).
 */
const BLANK = /\[\s*fill in\s*:/i;

export function hasBlank(text: string | null | undefined): boolean {
  return BLANK.test(text ?? '');
}

/** A blank that fits on a slide (110 characters), closing bracket included. */
export function blank(what: string): string {
  const ask = what.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim().replace(/\.$/, '') || 'a specific detail';
  const short = ask.length <= 96 ? ask : ask.slice(0, 93).replace(/\s+\S*$/, '');
  return `[Fill in: ${short}]`;
}

export interface SlideWords { text: string; hasPicture: boolean }

/** How many blanks are left across the slides and the caption. A slide with no words and no picture is one too. */
export function blankCount(slides: readonly SlideWords[], caption: string): number {
  const empty = slides.filter((s) => !/[\p{L}\p{N}\p{P}\p{S}]/u.test(s.text) && !s.hasPicture).length;
  return empty + [...slides.map((s) => s.text), caption].reduce((n, t) => n + [...t.matchAll(new RegExp(BLANK, 'gi'))].length, 0);
}
