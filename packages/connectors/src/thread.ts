// Per-account caption limits, splitting long words into a thread, and moving links into a reply.
// Pure and safe in the browser: the composer imports this file through '@sentstamp/connectors/thread'.
// Sources for every number: docs/platforms/<platform>.md (limits rechecked 2026-12-14).
import { CAPABILITIES } from './capabilities';
import { TAG_RE } from './tags';
import { findUrls, measureLength, utf8Length } from './validate';
import type { LengthUnit, Platform, PostType } from './types';

export { findUrls, measureLength, THREAD_PLATFORMS, threadParts } from './validate';
export type { LengthUnit } from './types';

/** X Premium "longer posts". help.x.com/en/using-x/x-premium, checked 2026-12-14 (read through search; the page refuses fetches). */
export const X_PREMIUM_MAX = 25_000;

/** The most parts one thread may have. Our own cap, not a platform rule. */
export const MAX_PARTS = 25;

export interface CaptionRule { max: number; unit: LengthUnit; maxBytes?: number }

export interface AccountLimits {
  /** Set by the owner on the Accounts page (X Premium). */
  captionMax?: number | null;
  /** Read from the platform for this account (a Mastodon server's own limit). */
  captionMaxDetected?: number | null;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/** One account's own limit, or undefined for the platform default: the owner's setting first, then what the platform reported. */
export function accountMax(a: AccountLimits): number | undefined {
  return [a.captionMax, a.captionMaxDetected].find(positive);
}

/** The caption rule for one account and post type. Null when the post type takes no caption. */
export function captionRule(platform: string, postType: PostType = 'text', a: AccountLimits = {}): CaptionRule | null {
  const caps = CAPABILITIES[platform as Platform];
  const pt = caps?.postTypes.find((p) => p.type === postType) ?? caps?.postTypes.find((p) => p.caption);
  if (!pt?.caption) return null;
  const { max, unit, maxBytes } = pt.caption;
  return { max: accountMax(a) ?? max, unit, ...(maxBytes !== undefined ? { maxBytes } : {}) };
}

/** How long the platform counts `text`. */
export const countFor = (text: string, rule: CaptionRule) => measureLength(text, rule.unit);

export const fits = (text: string, rule: CaptionRule) =>
  measureLength(text, rule.unit) <= rule.max && (rule.maxBytes === undefined || utf8Length(text) <= rule.maxBytes);


// ---------- splitting ----------

const PARAGRAPH = /\n[^\S\n]*\n\s*/g;
// After . ! ? or an ellipsis and a space; or straight after a CJK full stop, which needs no space.
const SENTENCE = /(?<=[.!?â€¦])\s+|(?<=[ã€‚ï¼ï¼Ÿ])/gu;
const SPACE = /\s+/g;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Largest index in `ends` (ascending) whose prefix fits, by binary search; -1 if none. */
function largestFitting(s: string, ends: number[], ok: (t: string) => boolean): number {
  let lo = 0;
  let hi = ends.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ok(s.slice(0, ends[mid]).trimEnd())) { best = ends[mid]!; lo = mid + 1; } else hi = mid - 1;
  }
  return best;
}

/** Where the first part of `s` ends: at a paragraph, else a sentence, else a word, else mid-word between letters. */
function cutPoint(s: string, ok: (t: string) => boolean): number {
  for (const re of [PARAGRAPH, SENTENCE, SPACE]) {
    const ends = [...s.matchAll(re)].map((m) => m.index ?? 0).filter((i) => i > 0);
    const at = largestFitting(s, ends, ok);
    if (at > 0) return at;
  }
  // One word longer than the limit: cut between whole letters (an emoji or accented letter is never split).
  const ends: number[] = [];
  for (const g of segmenter.segment(s)) if (g.index > 0) ends.push(g.index);
  ends.push(s.length);
  const at = largestFitting(s, ends, ok);
  return at > 0 ? at : ends[0]!; // even one letter is over: give it its own part rather than loop
}

/** A cut that would land inside a tagged person, @[Jane Doe], moves to just before the tag (or after it, if the tag opens the text). */
function outsideTag(text: string, at: number): number {
  if (!text.includes('@[')) return at;
  for (const m of text.matchAll(TAG_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (start < at && at < end) return start > 0 ? start : end;
  }
  return at;
}

function splitPlain(text: string, ok: (t: string) => boolean): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest && parts.length < 1000) {
    if (ok(rest)) { parts.push(rest); break; }
    const at = outsideTag(rest, cutPoint(rest, ok));
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return parts.filter(Boolean);
}

const label = (i: number, n: number) => `\n${i}/${n}`;

/**
 * Splits `text` into parts that each fit `rule`, breaking at paragraphs, then sentences, then words. Links and
 * emoji are counted the platform's way. With `numbered`, each part ends with "1/3" and so on, counted too.
 */
export function splitThread(text: string, rule: CaptionRule, opts: { numbered?: boolean } = {}): string[] {
  // A tagged person, @[Jane Doe], is never cut in two: its spaces are held together while splitting.
  if (!text.includes('@[')) return splitWords(text, rule, opts);
  return splitWords(text.replace(TAG_RE, (tag) => tag.replace(/\s/g, TAG_GLUE)), rule, opts).map((p) => p.replaceAll(TAG_GLUE, ' '));
}

/** Stands in for a space inside a tag while splitting: one character like a space, but never a break (and wider in bytes, so parts stay safe). */
const TAG_GLUE = '\uE000';

function splitWords(text: string, rule: CaptionRule, opts: { numbered?: boolean }): string[] {
  const plain = splitPlain(text, (t) => fits(t, rule));
  if (!opts.numbered || plain.length < 2) return plain;
  // Room for the widest label, recounted if adding labels pushed the count to more digits.
  let n = plain.length;
  for (let round = 0; round < 4; round++) {
    const room = { ...rule, max: rule.max - measureLength(label(n, n), rule.unit) };
    if (room.max < 1) return plain;
    const parts = splitPlain(text, (t) => fits(t, room) && (rule.maxBytes === undefined || utf8Length(t + label(n, n)) <= rule.maxBytes));
    if (String(parts.length).length <= String(n).length) return parts.map((p, i) => p + label(i + 1, parts.length));
    n = parts.length;
  }
  return plain;
}

/**
 * Takes every link out of the words and puts them in a reply of their own: [words, links]. Null when there is no
 * link or nothing would be left in the first part. The words are split further if they are still too long.
 */
export function linksToReply(text: string, rule: CaptionRule, opts: { numbered?: boolean } = {}): string[] | null {
  const urls = findUrls(text);
  if (!urls.length) return null;
  let words = '';
  let last = 0;
  for (const u of urls) { words += text.slice(last, u.start); last = u.end; }
  words = (words + text.slice(last)).replace(/[^\S\n]+([.,;:!?])/g, '$1').replace(/[^\S\n]{2,}/g, ' ').replace(/[^\S\n]+\n/g, '\n').trim();
  if (!words) return null;
  const links = urls.map((u) => u.url).join('\n');
  const head = splitThread(words, rule);
  const all = [...head, ...splitThread(links, rule)];
  if (!opts.numbered) return all;
  // Number across every part, words and links together.
  const room = { ...rule, max: rule.max - measureLength(label(all.length, all.length), rule.unit) };
  if (room.max < 1 || !all.every((p) => fits(p, room))) return all;
  return all.map((p, i) => p + label(i + 1, all.length));
}
