import { BANNED_PHRASES, findBanned, scrubText } from './banned.ts';
import { blank, hasBlank } from './blanks.ts';
import type { Aspect, BrandBrief, FormatSlide, SlideshowDraft, SlideshowFormat, SlideDraft, TextProvider } from './types.ts';

const PLATES: Record<string, [string, string][]> = {
  parenting: [['#1d3a5f', '#e7b15a'], ['#24352e', '#d7c4a3'], ['#3a2a22', '#e8d7c3'], ['#14261c', '#8fbfa8']],
  bakery: [['#6b2d1a', '#f2c14e'], ['#3d2314', '#e7d3b0'], ['#8a3b2a', '#f6e7c1'], ['#2c1810', '#c47a4a']],
  fantasy: [['#14210f', '#c5d86d'], ['#1a2744', '#f2f2f0'], ['#101410', '#7d9a62'], ['#2a2110', '#e0b15a']],
  building: [['#16181d', '#d7d4cc'], ['#1c2430', '#8aa4c8'], ['#201c18', '#e6e1d6'], ['#101418', '#f0f0ea']],
  general: [['#1c1c1e', '#d8d6d0'], ['#243044', '#e7e2d6'], ['#2a2420', '#c9b49a'], ['#101820', '#9bb0a8']],
};

const TAGS: Record<string, string[]> = {
  parenting: ['bedtime', 'screenfree', 'parenting', 'letters'],
  bakery: ['bakery', 'smallbusiness'],
  fantasy: ['fantasyfootball', 'waiverwire', 'startsit'],
  building: ['buildinpublic', 'shipping'],
  general: ['smallbusiness'],
};

/** The owner's whole description, or nothing. Never a stand-in and never cut: part of a claim can say more than the whole. */
export function nicheDetail(brand: BrandBrief): string {
  const raw = brand.description.replace(/\s+/g, ' ').trim();
  return !raw || /[.!?]$/.test(raw) ? raw : `${raw}.`;
}

/**
 * The owner's words as they are, or nothing. Words the phrase cleaner would change are left out whole:
 * taking "up to" out of "Save up to 40%" makes a different claim.
 */
function cleaned(text: string, brand: BrandBrief): string {
  return /[\p{L}\p{N}]/u.test(text) && !findBanned(text, brand.extraBanned).length && scrubText(text, brand.extraBanned) === text ? text : '';
}

/**
 * One slide without a text model. The owner's own words and plain advice are used as they are. Any other
 * line would be a claim nobody made, so it becomes a blank that says what belongs there.
 */
function offlineLine(slide: FormatSlide, brand: BrandBrief, used: { detail: boolean }): string {
  if (slide.line.trim() === '{detail}') {
    const detail = cleaned(nicheDetail(brand), brand).replace(/\.$/, '');
    if (!detail || detail.length > 110 || used.detail) return blank(slide.guidance);
    used.detail = true;
    return detail;
  }
  if (!slide.plain) return blank(slide.guidance);
  const audience = cleaned(brand.audience.trim(), brand);
  if (slide.line.includes('{audience}') && !audience) return blank('who it is for');
  // Only real words are scrubbed: scrubbing a blank could remove its marker and let it through to the calendar.
  return cleaned(slide.line.replaceAll('{audience}', audience).replace(/\s{2,}/g, ' ').trim(), brand) || blank(slide.guidance);
}

function plate(niche: string, index: number): { from: string; to: string } {
  const set = PLATES[niche] ?? PLATES.general!;
  const pair = set[index % set.length]!;
  return { from: pair[0], to: pair[1] };
}

function captionFor(brand: BrandBrief, hook: string): string {
  const name = cleaned(brand.productName.trim(), brand);
  const detail = cleaned(nicheDetail(brand), brand);
  const named = (brand.plugMode === 'caption' || brand.plugMode === 'both') && name;
  const said = [hasBlank(hook) ? '' : hook, named ? `${name}.` : '', detail].filter(Boolean).join(' ');
  return detail ? said : `${said} ${blank('one sentence on what this is')}`.trim();
}

function hashtagsFor(brand: BrandBrief): string[] {
  const base = TAGS[brand.niche] ?? TAGS.general!;
  const extra = brand.productName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 24);
  const tags = extra && brand.plugMode !== 'none' ? [extra, ...base] : [...base];
  return [...new Set(tags)].slice(0, 5).filter((t) => !findBanned(t, brand.extraBanned).length);
}

function plugLine(brand: BrandBrief): string {
  const name = cleaned(brand.productName.trim(), brand);
  if (!name) return blank('what this is, named the way you name it');
  const detail = cleaned(nicheDetail(brand), brand);
  const whole = `${name}. ${detail}`;
  return detail && whole.length <= 110 ? whole : `${name}. ${blank('one sentence on what this is')}`;
}

/** Offline writer. Used when no text model is configured, and as the fallback if a model call fails. */
export function writeLocal(brand: BrandBrief, format: SlideshowFormat): SlideshowDraft {
  const used = { detail: false };
  const slides: SlideDraft[] = format.slides.map((s, i) => ({
    role: s.role,
    text: offlineLine(s, brand, used),
    style: 'outline' as const,
    color: '#ffffff',
    align: 'center' as const,
    y: i === 0 ? 18 : 62,
    darken: 32,
    ...(() => {
      const p = plate(brand.niche || format.niche, i);
      return { plateFrom: p.from, plateTo: p.to };
    })(),
  }));
  applyPlug(slides, brand);
  const hook = slides[0]?.text ?? '';
  const reviewed = reviewSlides(slides, brand);
  return {
    formatId: format.id,
    formatName: format.name,
    title: (hasBlank(hook) ? format.name : hook).slice(0, 80),
    hook,
    caption: captionFor(brand, hook),
    hashtags: hashtagsFor(brand),
    slides: reviewed.slides,
    writer: 'local',
    notes: reviewed.notes,
  };
}

function applyPlug(slides: SlideDraft[], brand: BrandBrief): void {
  const name = brand.productName.trim();
  if (!name) return;
  if (brand.plugMode === 'none' || brand.plugMode === 'caption') {
    for (const s of slides) {
      if (s.role === 'plug' || hasBlank(s.text)) continue;
      // Taking the name out of a claim can change what it says, so the whole line goes.
      if (s.text.includes(name)) s.text = blank('a line without the product name');
    }
    return;
  }
  const last = slides.at(-1);
  if (!last) return;
  last.role = 'plug';
  last.text = plugLine(brand);
  last.y = 58;
}

export interface Review {
  slides: SlideDraft[];
  notes: string[];
}

/** A local pass over the weakest lines: banned phrases, empty slides, lines that will not fit. */
export function reviewSlides(slides: SlideDraft[], brand: BrandBrief): Review {
  const notes: string[] = [];
  const seen = new Set<string>();
  const next = slides.map((s) => {
    if (hasBlank(s.text)) return s.text.length <= 110 ? s : { ...s, text: blank('a shorter line for this slide') };
    let text = s.text.trim();
    const banned = findBanned(s.text, brand.extraBanned);
    if (banned.length) {
      // Cutting words out of a claim can change it ("save up to 40%"), so the whole line goes.
      text = blank('this line again, without a phrase you avoid');
      notes.push(`Left blank, because it used: ${banned.join(', ')}`);
      return { ...s, text };
    }
    if (text.length > 110) {
      text = blank('a shorter line for this slide');
      notes.push('A line was too long for the slide, so it was left blank.');
    }
    const key = text.toLowerCase();
    if (seen.has(key)) {
      text = blank('something the other slides do not say');
      notes.push('Two slides said the same thing. The second was left blank.');
    }
    seen.add(text.toLowerCase());
    if (!text) text = blank('a specific detail');
    if (!brand.showsChildren) text = stripChildFace(text);
    return { ...s, text };
  });
  return { slides: next, notes };
}

/** A line that puts a child's face or a named child on the slide becomes a blank: half of it could say something else. */
function stripChildFace(text: string): string {
  return /\b(child's face|kid's face|toddler|baby's face|my \d+-year-old)\b/i.test(text) ? blank('a line that does not describe a child') : text;
}

export function writerPrompt(brand: BrandBrief, format: SlideshowFormat, angle: string): { system: string; user: string } {
  const roles = format.slides.map((s, i) => `${i + 1}. ${s.role}: ${s.guidance}`).join('\n');
  const child = brand.showsChildren
    ? 'A child may be mentioned only as the audience of a letter. Do not describe a face, a name, a school, or anything that identifies a child.'
    : 'Do not mention a child\'s face, name, age, school, or anything that identifies a child. Write from the parent\'s side of the table.';
  return {
    system: [
      'You write photo-slideshow copy for one brand. Simple words. Actual details from the brief. No slogans.',
      'Never invent prices, dates, street addresses, statistics, or quotes. If a fact is missing, write around it.',
      'Do not use these phrases, even altered: ' + [...new Set([...BANNED_PHRASES, ...brand.extraBanned])].join('; '),
      child,
      'Return only JSON: {"hook":"","caption":"","hashtags":[""],"slides":[{"role":"","text":""}]}',
      'slides must have exactly the number of roles given, in that order.',
      'Each slide text is at most 90 characters, one or two short sentences, no hashtags.',
      'caption is one short paragraph. hashtags are words without the # mark, at most 5.',
      brand.plugMode === 'none' || brand.plugMode === 'caption'
        ? 'Do not put the product name on the slides. The caption may name it once.'
        : 'The last slide names the product in one concrete sentence.',
      'Picture policy is ' + brand.imagePolicy + '. Do not describe a picture you were not given.',
    ].join('\n'),
    user: [
      `Product: ${brand.productName || '(unnamed)'}`,
      brand.productUrl ? `URL: ${brand.productUrl}` : '',
      `Description: ${brand.description || '(none yet)'}`,
      `Voice: ${brand.voice || '(not set)'}`,
      `Audience: ${brand.audience || '(not set)'}`,
      `Niche: ${brand.niche || format.niche}`,
      `Format: ${format.name} (${format.kind}). ${format.summary}`,
      angle.trim() ? `Angle from the owner: ${angle.trim()}` : '',
      'Slide roles:',
      roles,
    ].filter(Boolean).join('\n'),
  };
}

interface ModelJson {
  hook?: unknown;
  caption?: unknown;
  hashtags?: unknown;
  slides?: unknown;
}

function asSlides(v: unknown, roles: FormatSlide[]): { role: string; text: string }[] | null {
  if (!Array.isArray(v) || v.length !== roles.length) return null;
  const out: { role: string; text: string }[] = [];
  for (let i = 0; i < v.length; i++) {
    const row = v[i];
    if (!row || typeof row !== 'object') return null;
    const text = (row as { text?: unknown }).text;
    if (typeof text !== 'string' || !text.trim()) return null;
    out.push({ role: roles[i]!.role, text: text.trim() });
  }
  return out;
}

function readReply(raw: string): ModelJson | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as ModelJson;
  } catch {
    return null;
  }
}

/** Banned phrases in the hook, caption and slides of a model reply, before any line is blanked. One entry per flagged line. */
function bannedInReply(raw: string, brand: BrandBrief, format: SlideshowFormat): string[][] {
  const json = readReply(raw);
  if (!json) return [];
  const lines = [json.hook, json.caption, ...(asSlides(json.slides, format.slides) ?? []).map((s) => s.text)];
  return lines.map((l) => (typeof l === 'string' ? findBanned(l, brand.extraBanned) : [])).filter((found) => found.length);
}

export function parseModelSlideshow(raw: string, brand: BrandBrief, format: SlideshowFormat): SlideshowDraft | null {
  const json = readReply(raw);
  if (!json) return null;
  const parsed = asSlides(json.slides, format.slides);
  if (!parsed) return null;
  const slides: SlideDraft[] = parsed.map((s, i) => {
    const p = plate(brand.niche || format.niche, i);
    return {
      role: s.role, text: s.text, style: 'outline', color: '#ffffff', align: 'center',
      y: i === 0 ? 18 : 62, darken: 32, plateFrom: p.from, plateTo: p.to,
    };
  });
  const reviewed = reviewSlides(slides, brand);
  const hook = typeof json.hook === 'string' && json.hook.trim() && !findBanned(json.hook, brand.extraBanned).length ? json.hook.trim() : reviewed.slides[0]?.text ?? '';
  const tags = Array.isArray(json.hashtags)
    ? json.hashtags.filter((t): t is string => typeof t === 'string').map((t) => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, 5)
    : hashtagsFor(brand);
  const caption = typeof json.caption === 'string' && json.caption.trim() && !findBanned(json.caption, brand.extraBanned).length
    ? json.caption.trim()
    : captionFor(brand, hook);
  return {
    formatId: format.id,
    formatName: format.name,
    title: hook.slice(0, 80),
    hook,
    caption,
    hashtags: tags.filter((t) => !findBanned(t, brand.extraBanned).length),
    slides: reviewed.slides,
    writer: 'model',
    notes: reviewed.notes,
  };
}

export async function writeSlideshow(
  brand: BrandBrief,
  format: SlideshowFormat,
  angle: string,
  text: TextProvider | null,
  bannedExtra: readonly string[] = [],
): Promise<SlideshowDraft> {
  const brief: BrandBrief = { ...brand, extraBanned: [...brand.extraBanned, ...bannedExtra] };
  if (!text) return writeLocal(brief, format);
  try {
    const prompt = writerPrompt(brief, format, angle);
    const raw = await text.complete(prompt);
    const parsed = parseModelSlideshow(raw, brief, format);
    if (!parsed) {
      const local = writeLocal(brief, format);
      local.notes = ['The model reply was not usable. These slides were written from the format instead.', ...local.notes];
      return local;
    }
    const banned = bannedInReply(raw, brief, format);
    if (!banned.length) return parsed;
    // One chance to reword. If it fails, the first reply stands with its flagged lines left blank.
    const again = await text.complete({
      system: prompt.system,
      user: [
        prompt.user,
        `Your last reply: ${raw}`,
        `It used these phrases: ${[...new Set(banned.flat())].join('; ')}. Reword only the lines that use them. Keep the facts in them, and keep every other line exactly as it is. Return the whole JSON again.`,
      ].join('\n'),
    }).catch(() => '');
    const reworded = parseModelSlideshow(again, brief, format);
    const blanks = (d: SlideshowDraft) => [d.caption, ...d.slides.map((s) => s.text)].filter(hasBlank).length;
    const better = reworded && bannedInReply(again, brief, format).length < banned.length
      && blanks(reworded) <= blanks(parsed);
    return better ? reworded : parsed;
  } catch (e) {
    const local = writeLocal(brief, format);
    const why = e instanceof Error && e.message ? ` (${e.message.slice(0, 240)})` : '';
    local.notes = [`The text model did not answer. These slides were written from the format instead.${why}`, ...local.notes];
    return local;
  }
}

export function slideQuery(brand: BrandBrief, slide: SlideDraft): string {
  const keys = brand.imageKeywords.filter(Boolean).slice(0, 4).join(' ');
  const fromLine = slide.text.split(/\s+/).filter((w) => w.length > 4).slice(0, 3).join(' ');
  const base = [keys, fromLine].filter(Boolean).join(' ') || brand.productName || brand.niche || 'still life';
  if (brand.imagePolicy === 'illustrated') return `${base} illustration flat color no people`;
  if (!brand.showsChildren) return `${base} no people no children`;
  return base;
}

export function imagePrompt(brand: BrandBrief, slide: SlideDraft, aspect: Aspect): string {
  const frame = aspect === '9:16' ? 'vertical 9:16' : '4:5 portrait';
  const style = brand.imagePolicy === 'illustrated'
    ? 'Flat illustration, printed-paper texture, no photorealism, no letters, no watermark.'
    : 'A real-looking photograph, natural light, no letters, no watermark, no logo.';
  const child = brand.showsChildren ? '' : ' No people. No children.';
  return `${style} ${frame}. Subject: ${slideQuery(brand, slide)}. Mood from this line, without drawing the words: ${slide.text}.${child}`;
}
