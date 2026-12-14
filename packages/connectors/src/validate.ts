import { PLATFORM_LABELS } from './capabilities';
import type {
  LengthUnit, MediaSpec, PlatformCapabilities, PostType, Rendition, TargetInput, ValidationResult,
} from './types';

// Override keys read here:
//   title                    string   (YouTube, Pinterest, TikTok photo, LinkedIn document)
//   consentGiven             boolean  required true where caps.requiresHumanConsentPerPost
//   privacyLevel             string   TikTok, from creator_info privacy_level_options
//   commercialContent, yourBrand, brandedContent   boolean  TikTok commercial content disclosure
//   maxVideoPostDurationSec  number   TikTok per-creator cap from creator_info

const POST_TYPE_LABELS: Record<PostType, string> = {
  feed_image: 'photo post', carousel: 'carousel', reel_short: 'short video', story: 'story', text: 'text-only post',
  thread: 'thread', pin: 'Pin', document: 'document post', local_post: 'local update', video: 'video post',
};

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const encoder = new TextEncoder();

export const graphemeLength = (s: string) => {
  let n = 0;
  for (const _ of segmenter.segment(s)) n++;
  return n;
};
export const utf8Length = (s: string) => encoder.encode(s).length;

// ---------- Links ----------

const URL_RE = new RegExp(
  String.raw`\bhttps?:\/\/[^\s<>"]+` +
    // Bare domains: common TLDs only, not inside emails or longer hostnames.
    String.raw`|(?<![@\w.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|co|app|dev|me|us|uk|ly|tv|gg|info|biz|xyz|shop|store)\b(?:\/[^\s<>"]*)?`,
  'gi',
);
const TRAILING_PUNCT = /[.,;:!?)\]'"]+$/;

export function findUrls(text: string): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(TRAILING_PUNCT, '');
    const start = m.index ?? 0;
    out.push({ start, end: start + url.length, url });
  }
  return out;
}

const stripUrls = (text: string) => text.replace(URL_RE, ' ');
const HASHTAG_RE = /(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/gu;
const MENTION_RE = /(?<![\p{L}\p{N}_.])@[\p{L}\p{N}_][\p{L}\p{N}_.]*/gu;

export const countHashtags = (text: string) => [...stripUrls(text).matchAll(HASHTAG_RE)].length;
export const countMentions = (text: string) => [...stripUrls(text).matchAll(MENTION_RE)].length;

// ---------- X weighted length ----------
// x.md: NFC, every URL counts 23, Latin and punctuation weigh 1, emoji, CJK and other Unicode weigh 2.
// Weight-1 ranges are twitter-text v3's (the library x.md points to); an emoji sequence counts 2 in total.

const X_URL_WEIGHT = 23;
const X_LIGHT_RANGES: [number, number][] = [[0x0000, 0x10ff], [0x2000, 0x200d], [0x2010, 0x201f], [0x2032, 0x2037]];
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function xWeigh(text: string): number {
  let n = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (EMOJI_RE.test(segment)) { n += 2; continue; }
    for (const ch of segment) {
      const cp = ch.codePointAt(0) ?? 0;
      n += X_LIGHT_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi) ? 1 : 2;
    }
  }
  return n;
}

export function xWeightedLength(text: string): number {
  const s = text.normalize('NFC');
  let total = 0;
  let last = 0;
  for (const u of findUrls(s)) {
    total += xWeigh(s.slice(last, u.start)) + X_URL_WEIGHT;
    last = u.end;
  }
  return total + xWeigh(s.slice(last));
}

export function measureLength(text: string, unit: LengthUnit): number {
  switch (unit) {
    case 'graphemes': return graphemeLength(text);
    case 'utf16': return text.length;
    case 'bytes_utf8': return utf8Length(text);
    case 'x_weighted': return xWeightedLength(text);
  }
}

// ---------- Threads ----------

/** Platforms whose API lets an account reply to its own post, so a long post can go out as a thread. */
export const THREAD_PLATFORMS: ReadonlySet<string> = new Set(['x', 'bluesky', 'threads', 'mastodon']);

/** The parts stored on a target (overrides.parts), when it is a thread of two or more. */
export function threadParts(overrides: Record<string, unknown> | null | undefined): string[] | null {
  const p = overrides?.parts;
  if (!Array.isArray(p) || p.length < 2 || !p.every((s) => typeof s === 'string' && s.trim())) return null;
  return p as string[];
}

/** overrides.replyTo, set by the engine on the later parts of a thread: the part just before, and the first part. */
export function replyRef(v: unknown): { id: string; rootId: string } | null {
  const r = v as { id?: unknown; rootId?: unknown } | null;
  return r && typeof r.id === 'string' && r.id && typeof r.rootId === 'string' && r.rootId ? { id: r.id, rootId: r.rootId } : null;
}

// ---------- Validator ----------

const err = (code: string, field: string, message: string, autoFix?: ValidationResult['autoFix']): ValidationResult =>
  autoFix ? { code, severity: 'error', field, message, autoFix } : { code, severity: 'error', field, message };
const warn = (code: string, field: string, message: string): ValidationResult => ({ code, severity: 'warning', field, message });

const fmt = (n: number) => n.toLocaleString('en-US');
const mb = (bytes: number) => `${fmt(Math.round((bytes / 1_000_000) * 10) / 10)} MB`;
const secs = (ms: number) => (ms >= 60_000 ? `${fmt(Math.round((ms / 60_000) * 10) / 10)} minutes` : `${fmt(ms / 1000)} seconds`);
const ratio = (r: number) => (Number.isFinite(r) ? (Math.round(r * 100) / 100).toString() : 'any');
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function captionTooLongMessage(p: string, unit: LengthUnit, n: number, max: number): string {
  const over = n - max;
  switch (unit) {
    case 'x_weighted':
      return `X counts this caption as ${fmt(n)} characters (each link counts as 23 and each emoji as 2); the limit is ${fmt(max)}. Cut about ${fmt(over)}.`;
    case 'bytes_utf8':
      return `The caption is too long for ${p}: it counts as ${fmt(n)} of ${fmt(max)}, because emoji and accented letters count extra. Cut about ${fmt(over)}.`;
    default:
      return `The caption is ${fmt(n)} characters long; ${p} allows ${fmt(max)}. Cut about ${fmt(over)}.`;
  }
}

export function mediaKind(mime: string): MediaSpec['kind'] {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  return 'document';
}

const mimeMatches = (allowed: string[], mime: string) =>
  allowed.some((a) => a === mime || (a.endsWith('/*') && mime.startsWith(a.slice(0, -1))));

function checkRendition(p: string, label: string, r: Rendition, i: number, specs: MediaSpec[], out: ValidationResult[]) {
  const f = `media[${i}]`;
  const n = i + 1;
  const kind = mediaKind(r.mime);
  const ofKind = specs.filter((s) => s.kind === kind);
  if (ofKind.length === 0) {
    const what = { image: 'a photo', video: 'a video', document: 'a document' }[kind];
    out.push(err('media.kind_unsupported', `${f}.mime`, `${p} doesn't accept ${what} in a ${label}. Remove item ${n} or pick another post type.`));
    return;
  }
  const spec = ofKind.find((s) => mimeMatches(s.mime, r.mime)) ?? ofKind[0]!;
  if (!mimeMatches(spec.mime, r.mime)) {
    out.push(err('media.format', `${f}.mime`, `${p} doesn't accept the file format of item ${n} (${r.mime}). We can convert it.`, 'rerender'));
  }
  if (kind !== 'document' && r.width > 0 && r.height > 0) {
    const a = r.width / r.height;
    const { min, max } = spec.aspectRatios;
    if (a < min * 0.99 || a > max * 1.01) {
      const range = min === max ? `exactly ${ratio(min)}` : `between ${ratio(min)} and ${ratio(max)}`;
      out.push(err('media.aspect', `${f}.aspect`, `Item ${n} has the wrong shape for ${p}: width divided by height must be ${range}, and it is ${ratio(a)}. We can crop or pad it.`, 'rerender'));
    }
    const dims: [boolean, string][] = [
      [spec.minWidth !== undefined && r.width < spec.minWidth, `at least ${fmt(spec.minWidth ?? 0)} pixels wide`],
      [spec.maxWidth !== undefined && r.width > spec.maxWidth, `at most ${fmt(spec.maxWidth ?? 0)} pixels wide`],
      [spec.minHeight !== undefined && r.height < spec.minHeight, `at least ${fmt(spec.minHeight ?? 0)} pixels tall`],
      [spec.maxHeight !== undefined && r.height > spec.maxHeight, `at most ${fmt(spec.maxHeight ?? 0)} pixels tall`],
    ];
    for (const [bad, need] of dims) {
      if (bad) out.push(err('media.dimensions', `${f}.dimensions`, `Item ${n} is ${fmt(r.width)}x${fmt(r.height)}; ${p} needs it ${need}. We can resize it.`, 'rerender'));
    }
  }
  if (r.bytes > spec.maxBytes) {
    out.push(err('media.too_large', `${f}.size`, `Item ${n} is ${mb(r.bytes)}; ${p} takes up to ${mb(spec.maxBytes)}. We can compress it.`, 'rerender'));
  }
  if (r.durationMs !== undefined) {
    if (spec.minDurationMs !== undefined && r.durationMs < spec.minDurationMs) {
      out.push(err('media.too_short', `${f}.duration`, `The video in item ${n} runs ${secs(r.durationMs)}; ${p} needs at least ${secs(spec.minDurationMs)}.`));
    }
    if (spec.maxDurationMs !== undefined && r.durationMs > spec.maxDurationMs) {
      out.push(err('media.too_long', `${f}.duration`, `The video in item ${n} runs ${secs(r.durationMs)}; ${p} allows up to ${secs(spec.maxDurationMs)}. Trim it.`));
    }
  }
}

/** Generic checks every connector's validate() runs. Pure. */
export function validateTarget(caps: PlatformCapabilities, target: TargetInput): ValidationResult[] {
  const p = PLATFORM_LABELS[caps.platform];
  const out: ValidationResult[] = [];
  const pt = caps.postTypes.find((t) => t.type === target.postType);
  const label = POST_TYPE_LABELS[target.postType];
  if (!pt) {
    out.push(err('post_type.unsupported', 'postType', `${p} can't publish a ${label} through its API. Pick another post type or remove ${p} from this post.`));
    return out;
  }
  const o = target.overrides ?? {};
  const caption = target.caption ?? '';

  // Caption. overrides.captionMax is this account's own limit (X Premium, a Mastodon server's setting);
  // overrides.parts is a thread, checked part by part.
  const parts = threadParts(o);
  if (parts && !THREAD_PLATFORMS.has(caps.platform)) {
    out.push(err('thread.unsupported', 'parts', `${p} has no way to post a thread. Write a shorter version instead.`));
  }
  // A lost answer is checked by searching for the part's words, so two parts with the same words could be mixed up.
  if (parts && new Set(parts.map((s) => s.trim())).size < parts.length) {
    out.push(err('thread.repeated_part', 'parts', 'Two parts of the thread say exactly the same thing. Change one, or number the parts.'));
  }
  if (!pt.caption) {
    if (caption.trim()) out.push(warn('caption.not_supported', 'caption', `${p} doesn't show a caption on a ${label}, so the caption will be left off.`));
  } else {
    const max = typeof o.captionMax === 'number' && Number.isInteger(o.captionMax) && o.captionMax > 0 ? o.captionMax : pt.caption.max;
    const texts = parts ?? [caption];
    texts.forEach((text, i) => {
      const where = parts ? `Part ${i + 1} of ${parts.length}: ` : '';
      const n = measureLength(text, pt.caption!.unit);
      if (n > max) {
        out.push(err('caption.too_long', parts ? `parts[${i}]` : 'caption', where + captionTooLongMessage(p, pt.caption!.unit, n, max), 'truncate_suggest'));
      }
      if (pt.caption!.maxBytes !== undefined && utf8Length(text) > pt.caption!.maxBytes) {
        out.push(err('caption.too_long_bytes', parts ? `parts[${i}]` : 'caption', `${where}The caption uses too many emoji or special characters for ${p}'s size limit. Remove some of them or shorten it.`, 'truncate_suggest'));
      }
      if (!parts && pt.caption!.truncatesAt !== undefined && n > pt.caption!.truncatesAt && n <= max) {
        out.push(warn('caption.truncated_in_feed', 'caption', `${p} shows only the first ${fmt(pt.caption!.truncatesAt)} characters in the feed; the rest sits behind "more".`));
      }
    });
  }

  // Title
  const title = str(o.title).trim();
  if (pt.title) {
    if (pt.title.required && !title) out.push(err('title.missing', 'title', `${p} needs a title for this ${label}. Add one.`));
    else if (title.length > pt.title.max) out.push(err('title.too_long', 'title', `The title is ${fmt(title.length)} characters long; ${p} allows ${fmt(pt.title.max)}.`, 'truncate_suggest'));
  }

  // Media count and specs
  const media = target.media ?? [];
  if (media.length < pt.media.min) {
    out.push(err('media.too_few', 'media', pt.media.min === 1
      ? `${p} needs a photo or video for a ${label}. Add one.`
      : `${p} needs at least ${pt.media.min} photos or videos in a ${label}; this one has ${media.length}.`));
  } else if (media.length > pt.media.max) {
    out.push(err('media.too_many', 'media', pt.media.max === 0
      ? `${p} doesn't allow photos or videos in a ${label}. Remove them or pick another post type.`
      : pt.media.max === 1
        ? `${p} allows one photo or video in a ${label}; this one has ${media.length}. Remove ${media.length - 1}.`
        : `${p} allows up to ${pt.media.max} photos or videos in a ${label}; this one has ${media.length}. Remove ${media.length - pt.media.max}.`));
  }
  media.forEach((r, i) => checkRendition(p, label, r, i, pt.media.specs, out));

  // Hashtags, mentions, links
  if (caps.hashtags) {
    const n = countHashtags(caption);
    if (n > caps.hashtags.max) out.push(err('caption.too_many_hashtags', 'caption', `The caption has ${n} hashtags; ${p} allows ${caps.hashtags.max}. Remove ${n - caps.hashtags.max}.`));
  }
  if (caps.mentions) {
    const n = countMentions(caption);
    if (n > caps.mentions.max) out.push(err('caption.too_many_mentions', 'caption', `The caption tags ${n} accounts; ${p} allows ${caps.mentions.max}. Remove ${n - caps.mentions.max}.`));
  }
  const links = findUrls(caption).length;
  if (caps.links && links > caps.links.max) {
    out.push(err('caption.too_many_links', 'caption', `The caption has ${links} links; ${p} allows ${caps.links.max}. Remove ${links - caps.links.max}.`));
  }
  if (pt.link === 'none' && links > 0) {
    out.push(warn('caption.link_not_clickable', 'caption', `${p} doesn't make links in this caption clickable. Consider "link in bio" instead.`));
  }

  // Owner choices and consent
  if (caps.requiresHumanConsentPerPost && o.consentGiven !== true) {
    out.push(err('consent.missing', 'overrides.consentGiven', `${p} requires you to approve this exact post yourself before it goes out. Review it and confirm.`));
  }
  for (const key of caps.requiredChoices ?? []) {
    // Inbox photo drafts are finished in the TikTok app, which is where privacy is chosen.
    if (caps.platform === 'tiktok' && key === 'privacyLevel' && o.tiktokPostMode === 'MEDIA_UPLOAD') continue;
    const v = o[key];
    if (v === undefined || v === null || v === '') {
      out.push(key === 'privacyLevel'
        ? err('privacy.not_chosen', 'overrides.privacyLevel', `Choose who can see this ${p} post. ${p} doesn't allow a default.`)
        : err('choice.missing', `overrides.${key}`, `${p} needs a choice for "${key}" on every post. Pick one.`));
    }
  }
  if (caps.platform === 'tiktok') validateTikTokChoices(o, media, out);

  // Disclosure the platform can't carry
  if (!caps.disclosureField && Object.values(target.disclosure ?? {}).some(Boolean)) {
    out.push(warn('disclosure.unsupported', 'disclosure', `${p} has no label for altered or synthetic media, so this post will go out without one.`));
  }
  return out;
}

function validateTikTokChoices(o: Record<string, unknown>, media: Rendition[], out: ValidationResult[]) {
  if (o.commercialContent === true && o.yourBrand !== true && o.brandedContent !== true) {
    out.push(err('disclosure.commercial_incomplete', 'overrides.commercialContent', 'You need to indicate if your content promotes yourself, a third party, or both.'));
  }
  if (o.brandedContent === true && o.privacyLevel === 'SELF_ONLY') {
    out.push(err('privacy.branded_private', 'overrides.privacyLevel', 'Branded content visibility cannot be set to private. Pick a wider audience.'));
  }
  const cap = typeof o.maxVideoPostDurationSec === 'number' ? o.maxVideoPostDurationSec * 1000 : undefined;
  if (cap !== undefined) {
    media.forEach((r, i) => {
      if (r.durationMs !== undefined && r.durationMs > cap) {
        out.push(err('media.too_long', `media[${i}].duration`, `This TikTok account can post videos up to ${secs(cap)}; this one runs ${secs(r.durationMs)}. Trim it.`));
      }
    });
  }
}
