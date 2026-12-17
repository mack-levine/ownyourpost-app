// How the composer splits a post that is too long for an account into a thread. Client-safe, no state of its own.
//  auto:   split live from the account's words whenever they are too long (or, with `links`, move the links to a reply).
//  manual: the person edited a part, so the parts stay exactly as they are until they ask to split again.
//  off:    no thread (the person undid it, or chose to write a shorter version).
import { fits, linksToReply, splitThread, type CaptionRule } from '@sentstamp/connectors/thread';

export interface SplitState { mode: 'auto' | 'manual' | 'off'; numbered: boolean; links: boolean; parts?: string[]; source?: string }
export const AUTO: SplitState = { mode: 'auto', numbered: false, links: false };

/** The "1/3" the splitter puts at the end of a numbered part. */
const PART_LABEL = /\n\d+\/\d+$/;

export interface Split {
  parts: string[] | null;
  /** The parts were edited by hand, so they no longer follow the words. */
  manual: boolean;
  /** Edited parts, and the full words changed since: the parts are still what goes out. */
  stale: boolean;
}
const NONE: Split = { parts: null, manual: false, stale: false };

/** The thread this account gets for these words, or none. `canThread` is false where a thread can't go. */
export function resolveSplit(text: string, rule: CaptionRule | null, canThread: boolean, st: SplitState = AUTO): Split {
  if (!canThread || !rule || st.mode === 'off') return NONE;
  if (st.mode === 'manual' && st.parts) return { parts: st.parts, manual: true, stale: st.source !== text };
  const opts = { numbered: st.numbered };
  const parts = (st.links ? linksToReply(text, rule, opts) : null) ?? (fits(text, rule) ? null : splitThread(text, rule, opts));
  return parts && parts.length >= 2 ? { parts, manual: false, stale: false } : NONE;
}

/** The person typed in part `i`: from now on the parts stay as they are. */
export const editPart = (st: SplitState, parts: string[], i: number, value: string, text: string): SplitState =>
  ({ ...st, mode: 'manual', parts: parts.map((p, j) => (j === i ? value : p)), source: text });

/** Numbering on or off. Edited parts keep their words; only the "1/3" is added or taken off. */
export function setNumbered(st: SplitState, numbered: boolean): SplitState {
  if (st.mode !== 'manual' || !st.parts) return { ...st, numbered };
  const bare = st.parts.map((p) => p.replace(PART_LABEL, ''));
  return { ...st, numbered, parts: numbered ? bare.map((p, i) => `${p}\n${i + 1}/${bare.length}`) : bare };
}

/** A thread saved on a post. Reopening a post never changes what it says: parts the splitter made from these words
 *  open as auto, so they follow the words again when the person edits them; anything else opens as edited parts. */
export function savedSplit(parts: string[], text: string, rule: CaptionRule | null = null, canThread = false): SplitState {
  const numbered = parts.every((p) => PART_LABEL.test(p));
  for (const links of [false, true]) {
    const st: SplitState = { mode: 'auto', numbered, links };
    const again = resolveSplit(text, rule, canThread, st).parts;
    if (again && again.length === parts.length && again.every((p, i) => p === parts[i])) return st;
  }
  return { mode: 'manual', numbered, links: false, parts, source: text };
}
