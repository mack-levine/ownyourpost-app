// Phrases that make a slideshow sound like every other one. Matched as whole phrases,
// case-insensitive. The list is the same idea as slideshow.sh's (about 45 entries).

export const BANNED_PHRASES: readonly string[] = [
  'unlock',
  'game changer',
  'game-changer',
  'gamechanger',
  'stop scrolling',
  'pov',
  "it's giving",
  'its giving',
  'era',
  'delve',
  'elevate your',
  'unleash',
  'supercharge',
  'next-level',
  'next level',
  'revolutionize',
  'cutting-edge',
  'cutting edge',
  'seamless',
  'robust',
  'leverage',
  'dive in',
  'buckle up',
  "you won't believe",
  'wait for it',
  'this is your sign',
  'hot take',
  'unpopular opinion',
  'in a world where',
  'strap in',
  'mind blown',
  'mind-blowing',
  'mindblowing',
  'secret sauce',
  'level up',
  'level-up',
  'crush it',
  'crushing it',
  'vibe check',
  'main character',
  'rent free',
  'no cap',
  'fr fr',
  'periodt',
  'ate and left',
  'understood the assignment',
  'let me put you on',
  'not gonna lie',
  'hear me out',
  'link in bio',
];

const phrase = (p: string) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the text contains a banned phrase as a whole word or phrase. */
export function findBanned(text: string, extra: readonly string[] = []): string[] {
  const found: string[] = [];
  const hay = text.toLowerCase();
  for (const raw of [...BANNED_PHRASES, ...extra]) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    const re = new RegExp(`(?:^|[^a-z0-9])${phrase(p)}(?=$|[^a-z0-9])`, 'i');
    if (re.test(hay)) found.push(p);
  }
  return found;
}

/**
 * Drops banned phrases and cleans the gap they leave. A slide that becomes empty
 * is the caller's problem; this only removes the phrase.
 */
export function scrubText(text: string, extra: readonly string[] = []): string {
  // A [Fill in: ...] blank is set aside: scrubbing inside it could remove its marker and let it through to the calendar.
  const blanks: string[] = [];
  let out = text.replace(/\[\s*fill in\s*:[^\]]*\]?/gi, (m) => { blanks.push(m); return '\uE000'; });
  const all = [...BANNED_PHRASES, ...extra].map((p) => p.trim()).filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const p of all) {
    const re = new RegExp(`(?:^|[^a-z0-9])${phrase(p)}(?=$|[^a-z0-9])`, 'gi');
    out = out.replace(re, (m) => (m[0] && /[^a-z0-9]/i.test(m[0]) && m[0].toLowerCase() !== p[0]?.toLowerCase() ? m[0] : ''));
  }
  return out.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[,.\s]+/, '').trim()
    .replace(/\uE000/g, () => blanks.shift() ?? '');
}
