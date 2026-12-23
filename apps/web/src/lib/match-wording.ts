// "Match the others": puts one account's words back to the post's main words. Client-safe, no state of its own.
// On X the links stay out: X charges far more for a post with a link, so matching must never put one back unasked. A person who wants the link there can still type it in X's own wording.
import { findUrls, type CaptionRule } from '@sentstamp/connectors/thread';
import { savedSplit } from './auto-split';
import { TLDS } from './tlds';

const NO_LINKS = new Set(['x']);
/** True where matching the others leaves links out. */
export const leavesLinksOut = (platform: string) => NO_LINKS.has(platform);
/** What a line ends with when it only leads up to its link. */
const LEAD_END = /(?:[\s:\-–—>→➡👉👇]|\uFE0F)+$/u;
/** A licensed track's credit (lib/music.ts) needs its links wherever the video goes. */
const CREDIT = /^Music: ".*\bCC BY\b/;

const BARE = /(?<![@\p{L}\p{M}\p{N}_.-])(?:[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?\.)+(xn--[a-z0-9-]*[a-z0-9]|[\p{L}\p{M}]{2,24})(?![\p{L}\p{M}\p{N}_-])(?:\/[^\s<>"]*)?/giu;
/** Every link in a line as X sees them: findUrls, and bare addresses with any real ending ("pinehill.art"). */
function linksIn(line: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = findUrls(line);
  for (const m of line.matchAll(BARE)) {
    const start = m.index;
    const end = start + m[0].replace(/[.,;:!?)\]'"]+$/, '').length;
    const ending = m[1]!.normalize('NFC').toLowerCase();
    if ((ending.startsWith('xn--') || TLDS.has(ending)) && !out.some((u) => start < u.end && u.start < end)) out.push({ start, end });
  }
  return out.sort((a, b) => a.start - b.start);
}

const norm = (s: string) => s.replace(/\r\n?/g, '\n').trim();

/** Every link in the words, a music credit's included. */
export const linksOf = (text: string) => text.split('\n').flatMap((line) => linksIn(line).map((u) => line.slice(u.start, u.end)));

/** Lines reworded to read well without their link (lib/reword-lines.ts), by the line they replace. Empty: the line goes. */
export type Reworded = Record<string, string>;

/** The words without their links. A short line that only introduces its link ("Want in? example.com") goes with it. */
export function withoutLinks(text: string, reworded: Reworded = {}): string {
  let cut = false;
  const lines = text.split('\n').flatMap((line) => {
    const urls = CREDIT.test(line) ? [] : linksIn(line);
    if (!urls.length) return [line];
    cut = true;
    if (Object.hasOwn(reworded, line)) return reworded[line] ? [reworded[line]] : [];
    let rest = '';
    let last = 0;
    for (const u of urls) { rest += line.slice(last, u.start); last = u.end; }
    const tail = line.slice(last);
    rest = (rest + tail).replace(/\(\s*\)/g, '').replace(/[^\S\n]+([.,;:!?])/g, '$1').replace(/[^\S\n]{2,}/g, ' ').trim();
    const atEnd = !/[\p{L}\p{N}]/u.test(tail);
    const words = rest.split(/\s+/).length;
    const lead = atEnd && (words === 1 || (words <= 5 && (/\?$/.test(rest) || LEAD_END.test(rest))));
    if (lead || !/[\p{L}\p{N}]/u.test(rest)) return [];
    return [atEnd ? rest.replace(LEAD_END, '') : rest];
  });
  return cut ? lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : text;
}

/** What can stand right before a link at the end of a line and still read well once the link is gone. */
const FINISHED = /(?:[.!?…:\-–—>→➡👉👇]|\uFE0F)\s*$/u;
/** The lines that need rewording, because their link is part of the sentence ("Smackfantasy.com gives every team a number"). */
export function brokenLines(text: string, reworded: Reworded = {}): string[] {
  return [...new Set(text.split('\n'))].filter((line) => {
    if (CREDIT.test(line) || Object.hasOwn(reworded, line)) return false;
    const urls = linksIn(line);
    if (!urls.length) return false;
    // Goes with its link: fine for a link alone or a finished lead-in ("Want in?"), not for "Avoid example.com".
    if (!withoutLinks(line)) {
      const before = line.slice(0, urls[0]!.start);
      return /[\p{L}\p{N}]/u.test(before) && !FINISHED.test(before);
    }
    // A link in brackets of its own leaves the sentence whole.
    const inSentence = urls.filter((u) => !(/\(\s*$/.test(line.slice(0, u.start)) && /^\s*\)/.test(line.slice(u.end))));
    const [only] = inSentence;
    return !!only && (inSentence.length > 1 || !!line.slice(only.end).trim() || !FINISHED.test(line.slice(0, only.start)));
  });
}

/** The matched words still hold a link: a music credit's, the only ones withoutLinks keeps. */
export const keepsCreditLinks = (platform: string, match: string) => NO_LINKS.has(platform) && match.split('\n').some((line) => linksIn(line).length > 0);

/** What this platform says when it matches the main words, or null when nothing would be left to say. */
export function matchedText(platform: string, main: string, reworded?: Reworded): string | null {
  if (!NO_LINKS.has(platform)) return main;
  return withoutLinks(main, reworded) || null;
}

export interface Wording {
  /** same: the main words. no_link: the main words with the links left out. own: something else, or a sentence that
   *  broke when its link came out. */
  state: 'same' | 'no_link' | 'own';
  /** What it would say after "Match the others"; null when that can't be offered. */
  match: string | null;
}

/** How one account's words compare with the main ones. `parts` is its saved thread: one the splitter made from the
 *  words still follows them; one a person edited is its own wording. */
export function wordingOf(platform: string, main: string, own: string | null | undefined, parts: string[] | null = null, rule: CaptionRule | null = null, reworded?: Reworded): Wording {
  const words = own ?? main;
  const match = matchedText(platform, main, reworded);
  const edited = !!parts && savedSplit(parts, words, rule, true).mode === 'manual';
  if (!edited && norm(words) === norm(main)) return { state: 'same', match };
  if (!edited && match !== null && norm(words) === norm(match)) return { state: NO_LINKS.has(platform) && brokenLines(main, reworded).length ? 'own' : 'no_link', match };
  return { state: 'own', match };
}

/** True when an account's words are the main ones with a link cut out of the middle of a sentence, and nobody has agreed to
 *  a rewording that reads just like that. */
export function cutShort(platform: string, main: string, own: string, reworded?: Reworded): boolean {
  if (!NO_LINKS.has(platform)) return false;
  if (norm(own) === norm(withoutLinks(main, reworded))) return brokenLines(main, reworded).length > 0;
  return norm(own) === norm(withoutLinks(main)) && brokenLines(main).length > 0;
}

/** While the main words are being typed: an account that matches them without the links keeps matching. */
export function followMain(platform: string, own: string, before: string, after: string, reworded?: Reworded): string {
  if (!NO_LINKS.has(platform) || norm(own) !== norm(withoutLinks(before, reworded))) return own;
  return matchedText(platform, after, reworded) ?? own;
}
