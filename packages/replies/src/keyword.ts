// Keyword rules for native replies (docs/replies.md, "Keyword rules").
//
// A comment matches when, after Unicode NFKC normalization and trimming, and after removing punctuation, symbols and
// emoji from both ends, what is left is one word equal to the keyword, ignoring case. So " MENU! ", "menu.", "Menu 🍪"
// and the full-width "ＭＥＮＵ" match MENU; "menuboard", "no menu please" and "me nu" do not.
// Keywords are 2 to 30 ASCII letters or digits. Letters with accents in a comment are kept as they are, so "MENÚ" does
// not match MENU: a near miss is left alone rather than guessed at.

const EDGE = /^[\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}\s]+|[\p{P}\p{S}\p{Z}\p{Cc}\p{Cf}\s]+$/gu;
const INNER_SPACE = /[\s\p{Z}]/u;

/** The single word a comment could match, upper-cased, or null when it is not one word (or is too long to be a keyword). */
export function commentWord(text: string): string | null {
  const t = String(text ?? '').normalize('NFKC').replace(EDGE, '');
  if (!t || t.length > 64 || INNER_SPACE.test(t)) return null;
  return t.toUpperCase();
}

/** A keyword as stored, or null when it is not 2 to 30 ASCII letters or digits. */
export function normalizeKeyword(k: string): string | null {
  const t = String(k ?? '').normalize('NFKC').trim();
  return /^[A-Za-z0-9]{2,30}$/.test(t) ? t.toUpperCase() : null;
}

export interface MatchExplanation { matches: boolean; why: string }

/** For the "Try a comment" simulator: whether a comment matches, and why in plain words. */
export function explainMatch(comment: string, keyword: string): MatchExplanation {
  const k = normalizeKeyword(keyword);
  if (!k) return { matches: false, why: 'Set a keyword first: 2 to 30 letters or numbers, no spaces.' };
  if (!String(comment ?? '').trim()) return { matches: false, why: 'Type a comment to try it.' };
  const w = commentWord(comment);
  if (w === k) return { matches: true, why: `Matches ${k}. Capitals, spaces and punctuation at the ends don’t matter.` };
  if (w === null) return { matches: false, why: `No reply: the comment must be just the word ${k}, on its own. “${comment.trim().slice(0, 40)}” has other words in it.` };
  if (w.includes(k)) return { matches: false, why: `No reply: “${w}” contains ${k} but isn’t the same word.` };
  return { matches: false, why: `No reply: “${w}” isn’t ${k}.` };
}

/** Renders the reply exactly as it would be sent. */
export const renderReply = (template: string, offerUrl: string) => String(template ?? '').split('{offer_link}').join(offerUrl);

/** Problems with a reply template, in plain words. */
export function replyProblems(template: string, offerUrl: string | null): string[] {
  const out: string[] = [];
  const t = String(template ?? '');
  const n = t.split('{offer_link}').length - 1;
  if (!t.trim()) out.push('Write the reply.');
  if (n === 0) out.push('Put {offer_link} in the reply where the link goes. Without it, people get no link.');
  if (n > 1) out.push('Use {offer_link} once.');
  if (/https?:\/\//i.test(t.split('{offer_link}').join(''))) out.push('Leave other web addresses out. Only the offer link is sent.');
  if (renderReply(t, offerUrl ?? 'https://x.example/r/xxxxxxxxxxxxxxxxxxxxxx').length > 900) out.push('Keep the reply under 900 characters.');
  return out;
}

/** Problems with a caption for a keyword offer (never changes the caption; it only warns). */
export function captionProblems(caption: string, keyword: string | null): string[] {
  const k = keyword ? normalizeKeyword(keyword) : null;
  if (!k) return [];
  const words = String(caption ?? '').normalize('NFKC').toUpperCase().split(/[^\p{L}\p{N}]+/u);
  return words.includes(k) ? [] : [`The caption doesn’t mention ${k}. People won’t know what to comment.`];
}
