import { blank } from '@sentstamp/slideshow';

// Reads an RSS 2.0, RSS 1.0 or Atom feed into its title and items, and builds the words of the draft each new
// item becomes (migration 0040). Only the feed's own text is used: the item's title and its link. The line a
// social post needs about why it is worth reading is left as a "[Fill in: ...]" blank, so nothing is made up,
// and a post with a blank left cannot be given a time until a person writes it.
//
// A small reader rather than a full XML parser: it never expands entities the feed declares (so a hostile
// feed cannot blow up), and it only looks for the few tags it needs. Tags are found with indexOf, never with
// a pattern that rescans on a miss, so broken markup costs one pass over the text, not one per tag.

export interface FeedItem { key: string; title: string; link: string | null; publishedAt: string | null }
export interface ParsedFeed { title: string | null; items: FeedItem[] }

export class FeedError extends Error {}

export const MAX_ITEMS = 50;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Replaces each open...close span with keep(inner). Linear: after a miss on `close` there is no later one,
 * so the rest is kept as it is (unclosed: 'keep') or dropped (unclosed: 'drop').
 */
function spans(text: string, open: string, close: string, keep: (inner: string) => string, unclosed: 'keep' | 'drop'): string {
  let out = '';
  let i = 0;
  for (;;) {
    const s = text.indexOf(open, i);
    if (s < 0) return out + text.slice(i);
    const e = text.indexOf(close, s + open.length);
    if (e < 0) return out + (unclosed === 'keep' ? text.slice(i) : text.slice(i, s));
    out += text.slice(i, s) + keep(text.slice(s + open.length, e));
    i = e + close.length;
  }
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isTagEnd = (c: string | undefined) => c === undefined || c === '>' || c === '/' || isSpace(c);

/**
 * Where `needle` next starts at or after `from`, ignoring case, or -1. A literal search with no backtracking,
 * on the original text, so offsets never drift the way they would on text.toLowerCase() (which can change
 * the length, as "İ" does).
 */
const needles = new Map<string, RegExp>();
function find(text: string, needle: string, from: number): number {
  let re = needles.get(needle);
  if (!re) {
    re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    needles.set(needle, re);
  }
  re.lastIndex = from;
  return re.exec(text)?.index ?? -1;
}

/** The next whole </tag> or </tag  > at or after `from` (not </tag:other>, not one cut off at the end), or -1. */
function findClose(text: string, close: string, from: number): number {
  for (let i = from; ;) {
    const e = find(text, close, i);
    if (e < 0) return -1;
    let j = e + close.length;
    while (isSpace(text[j])) j++;
    if (text[j] === '>') return e;
    i = j;
  }
}

/**
 * Where the first whole <name ...> tag starts (not <name:other> or <name-other>, and not one cut off before its
 * >), or -1.
 */
function tagAt(text: string, name: string): number {
  const open = `<${name}`;
  for (let i = 0; ;) {
    const s = find(text, open, i);
    if (s < 0) return -1;
    if (isTagEnd(text[s + open.length]) && tagEnd(text, s + open.length) >= 0) return s;
    i = s + open.length;
  }
}

/**
 * The > that ends an opening tag, skipping any inside quoted attribute values, or -1 when the tag is broken:
 * a < (never allowed inside a tag, quoted or not) or the end of the text comes first. Each scan stops at the
 * next <, so scanning every tag costs one pass in all.
 */
function tagEnd(text: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '<') return -1;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * `text` with the inside of each CDATA section and each whole <?...?> processing instruction blanked to spaces
 * of the same length, so a tag written as text inside one is never found as a tag, and every offset still
 * points at the same place in `text`. One pass.
 */
function maskCdata(text: string): string {
  let out = '';
  let i = 0;
  let cdata = text.indexOf('<![CDATA[');
  let pi = text.indexOf('<?');
  for (;;) {
    if (cdata >= 0 && cdata < i) cdata = text.indexOf('<![CDATA[', i);
    if (pi >= 0 && pi < i) pi = text.indexOf('<?', i);
    if (cdata < 0 && pi < 0) return out + text.slice(i);
    if (cdata >= 0 && (pi < 0 || cdata < pi)) {
      const e = text.indexOf(']]>', cdata + 9);
      const stop = e < 0 ? text.length : e;
      out += text.slice(i, cdata + 9) + ' '.repeat(stop - cdata - 9);
      if (e < 0) return out;
      out += ']]>';
      i = e + 3;
    } else {
      const e = text.indexOf('?>', pi + 2);
      const stop = e < 0 ? text.length : e + 2;
      out += text.slice(i, pi) + ' '.repeat(stop - pi);
      if (e < 0) return out;
      i = stop;
    }
  }
}

/**
 * The <tag ...>body</tag> elements of `text`, in order, at most `limit`. A self-closing <tag .../> has an empty
 * body, and so does one whose closing tag never comes. One pass: once a closing tag is missing, no later one
 * is looked for. Tags are looked for outside CDATA only; bodies and attributes come from the original text.
 */
function elements(text: string, tag: string, limit = Infinity): { attrs: string; body: string }[] {
  const open = `<${tag}`;
  const close = `</${tag}`;
  const seen = maskCdata(text);
  const out: { attrs: string; body: string }[] = [];
  let noClose = false;
  let i = 0;
  while (out.length < limit) {
    const s = find(seen, open, i);
    if (s < 0) break;
    if (!isTagEnd(seen[s + open.length])) { i = s + open.length; continue; }
    const gt = tagEnd(seen, s + open.length);
    if (gt < 0) { i = s + open.length; continue; }   // a broken tag: not an element
    const attrs = text.slice(s + open.length, gt);
    const selfClosing = attrs.endsWith('/');
    const e = noClose || selfClosing ? -1 : findClose(seen, close, gt + 1);
    if (e < 0) {
      if (!selfClosing) noClose = true;
      out.push({ attrs, body: '' });
      i = gt + 1;
      continue;
    }
    out.push({ attrs, body: text.slice(gt + 1, e) });
    i = e + close.length;
  }
  return out;
}

/**
 * `raw` with each CDATA section turned into escaped text and each <?...?> instruction removed (it is not text
 * and takes no space), whichever comes first winning, so a marker inside one never starts the other. An
 * unclosed one runs to the end and is dropped. One pass.
 */
function unwrap(raw: string): string {
  let out = '';
  let i = 0;
  let cdata = raw.indexOf('<![CDATA[');
  let pi = raw.indexOf('<?');
  for (;;) {
    if (cdata >= 0 && cdata < i) cdata = raw.indexOf('<![CDATA[', i);
    if (pi >= 0 && pi < i) pi = raw.indexOf('<?', i);
    if (cdata < 0 && pi < 0) return out + raw.slice(i);
    if (cdata >= 0 && (pi < 0 || cdata < pi)) {
      const e = raw.indexOf(']]>', cdata + 9);
      if (e < 0) return out + raw.slice(i, cdata);
      out += raw.slice(i, cdata) + raw.slice(cdata + 9, e).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      i = e + 3;
    } else {
      const e = raw.indexOf('?>', pi + 2);
      if (e < 0) return out + raw.slice(i, pi);
      out += raw.slice(i, pi);
      i = e + 2;
    }
  }
}

/** Plain text of a field. `asWritten` keeps text from CDATA exactly (for keys): no tag stripping after decoding. */
function decode(raw: string, asWritten = false): string {
  const bare = unwrap(raw);
  const entities = spans(bare, '<', '>', () => ' ', 'keep')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
      if (code[0] === '#') {
        const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
      }
      return NAMED[code.toLowerCase()] ?? whole;
    });
  // A title written with markup inside CDATA comes back as text with tags; drop those too.
  return (asWritten ? entities : spans(entities, '<', '>', () => ' ', 'keep')).replace(/\s+/g, ' ').trim();
}

/**
 * The feed without its <!-- comments -->. A CDATA section or <?...?> instruction is kept whole, so a literal
 * "<!--" written inside one is not a comment. One pass: each marker is looked for again only after it has
 * been passed.
 */
function stripComments(xml: string): string {
  let out = '';
  let i = 0;
  let comment = xml.indexOf('<!--');
  let cdata = xml.indexOf('<![CDATA[');
  let pi = xml.indexOf('<?');
  for (;;) {
    if (comment >= 0 && comment < i) comment = xml.indexOf('<!--', i);
    if (cdata >= 0 && cdata < i) cdata = xml.indexOf('<![CDATA[', i);
    if (pi >= 0 && pi < i) pi = xml.indexOf('<?', i);
    if (comment < 0) return out + xml.slice(i);
    const other = cdata >= 0 && (pi < 0 || cdata < pi) ? cdata : pi;
    if (other >= 0 && other < comment) {
      const [shut, len] = other === cdata ? [']]>', 3] : ['?>', 2];
      const end = xml.indexOf(shut, other + (other === cdata ? 9 : 2));
      if (end < 0) return out + xml.slice(i);
      out += xml.slice(i, end + len);
      i = end + len;
      continue;
    }
    const end = xml.indexOf('-->', comment + 4);
    if (end < 0) return out + xml.slice(i, comment);
    out += xml.slice(i, comment);
    i = end + 3;
  }
}

/**
 * Where the document's root element starts and which feed root it is, or null. Reads the prolog the way XML
 * defines it: an optional byte-order mark, then any whitespace, <?...?> instructions, <!-- comments --> and
 * one <!DOCTYPE ...> (its [ ... ] part included, quotes respected), and then the root, which must be <rss>,
 * <rdf:RDF> or <feed> with a proper end. Nothing in the prolog is read as markup of the feed.
 */
function feedRoot(xml: string): { at: number; atom: boolean; name: string } | null {
  let i = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  let doctype = false;
  for (;;) {
    while (isSpace(xml[i])) i++;
    if (xml.startsWith('<?', i)) {
      const e = xml.indexOf('?>', i + 2);
      if (e < 0) return null;
      i = e + 2;
    } else if (xml.startsWith('<!--', i)) {
      const e = xml.indexOf('-->', i + 4);
      if (e < 0) return null;
      i = e + 3;
    } else if (xml.slice(i, i + 9).toUpperCase() === '<!DOCTYPE') {
      if (doctype) return null;   // XML allows one
      doctype = true;
      let quote: string | null = null;
      let inSubset = false;
      let j = i + 9;
      for (; j < xml.length; j++) {
        const c = xml[j];
        if (quote) { if (c === quote) quote = null; }
        else if (inSubset && (xml.startsWith('<!--', j) || xml.startsWith('<?', j))) {
          // A comment or instruction in the subset is skipped whole: a quote inside it starts nothing.
          const [shut, from] = xml.startsWith('<!--', j) ? ['-->', j + 4] : ['?>', j + 2];
          const e = xml.indexOf(shut, from);
          if (e < 0) return null;
          j = e + shut.length - 1;
        }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '[') inSubset = true;
        else if (c === ']') inSubset = false;
        else if (c === '>' && !inSubset) break;
      }
      if (j >= xml.length) return null;
      i = j + 1;
    } else {
      break;
    }
  }
  for (const [name, atom] of [['rss', false], ['rdf:RDF', false], ['feed', true]] as const) {
    const open = `<${name}`;
    if (xml.slice(i, i + open.length).toLowerCase() === open.toLowerCase()
        && isTagEnd(xml[i + open.length]) && tagEnd(xml, i + open.length) >= 0) {
      return { at: i, atom, name };
    }
  }
  return null;
}

/** The text of the first <name> element, trying each name in turn. */
function tagText(block: string, names: string[], asWritten = false): string | null {
  for (const name of names) {
    const first = elements(block, name, 1)[0];
    if (first) {
      const text = decode(first.body, asWritten);
      if (text) return text;
    }
  }
  return null;
}

/**
 * A tag's attributes, read left to right in one pass: name, then an optional = and a quoted or bare value.
 * Text inside a quoted value is never taken for another attribute. The first of a repeated name wins.
 */
function attrsOf(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  const n = raw.length;
  let i = 0;
  while (i < n) {
    while (i < n && (isSpace(raw[i]) || raw[i] === '/')) i++;
    const start = i;
    while (i < n && !isSpace(raw[i]) && raw[i] !== '=' && raw[i] !== '/') i++;
    const name = raw.slice(start, i).toLowerCase();
    while (i < n && isSpace(raw[i])) i++;
    if (raw[i] !== '=') {
      if (name && !out.has(name)) out.set(name, '');
      if (i === start) i++;
      continue;
    }
    i++;
    while (i < n && isSpace(raw[i])) i++;
    const quote = raw[i];
    let value: string;
    if (quote === '"' || quote === "'") {
      const shut = raw.indexOf(quote, i + 1);
      if (shut < 0) break;
      value = raw.slice(i + 1, shut);
      i = shut + 1;
    } else {
      const from = i;
      while (i < n && !isSpace(raw[i])) i++;
      value = raw.slice(from, i);
    }
    if (name && !out.has(name)) out.set(name, decode(value));
  }
  return out;
}

const attr = (attrs: string, name: string): string | null => attrsOf(attrs).get(name) || null;

/** An http(s) address, resolved against the feed's own address when it is relative. */
function webLink(raw: string | null, base: string | null): string | null {
  if (!raw) return null;
  try {
    const u = base ? new URL(raw, base) : new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function itemLink(block: string, base: string | null): string | null {
  // Atom: <link href="..."/>, the alternate one when several are given.
  const links = elements(block, 'link');
  const withHref = links.filter((l) => attr(l.attrs, 'href'));
  if (withHref.length) {
    const alt = withHref.find((l) => !attr(l.attrs, 'rel') || attr(l.attrs, 'rel') === 'alternate') ?? withHref[0]!;
    return webLink(attr(alt.attrs, 'href'), base);
  }
  return webLink(links.map((l) => decode(l.body)).find(Boolean) ?? null, base);
}

function when(block: string): string | null {
  const raw = tagText(block, ['pubDate', 'published', 'updated', 'dc:date']);
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Where the root element's own closing tag starts in `seen` (masked text that begins with the root), or the
 * end of the text when it never closes. Elements inside with the root's name are counted, so a nested
 * </feed> does not end it early. One pass.
 */
function rootEnd(seen: string, name: string): number {
  const open = `<${name}`;
  const close = `</${name}`;
  const rootGt = tagEnd(seen, open.length);
  if (rootGt >= 0 && seen[rootGt - 1] === '/') return rootGt + 1;   // <rss/>: an empty feed, nothing after it counts
  let depth = 0;
  let o = 0;
  let c = 0;
  let nextOpen = -2;
  let nextClose = -2;
  for (;;) {
    if (nextOpen === -2) {
      nextOpen = -1;
      for (let at = o; ;) {
        const s = find(seen, open, at);
        if (s < 0) break;
        const gt = isTagEnd(seen[s + open.length]) ? tagEnd(seen, s + open.length) : -1;
        if (gt >= 0 && seen[gt - 1] !== '/') { nextOpen = s; o = gt + 1; break; }
        at = s + open.length;
      }
    }
    if (nextClose === -2) {
      nextClose = findClose(seen, close, c);
      if (nextClose >= 0) c = nextClose + close.length;
    }
    if (nextOpen >= 0 && (nextClose < 0 || nextOpen < nextClose)) {
      depth++;
      nextOpen = -2;
    } else if (nextClose >= 0) {
      depth--;
      if (depth <= 0) return nextClose;
      nextClose = -2;
    } else {
      return seen.length;
    }
  }
}

/** Reads a feed. `base` is the address it came from, for relative links. Throws FeedError when it is not a feed. */
export function parseFeed(xml: string, base: string | null = null): ParsedFeed {
  // The root decides the kind: <feed> is Atom, <rss> and <rdf:RDF> are RSS. An <item> inside an Atom entry's
  // content, markup in the DOCTYPE, or a feed tag inside some other document does not count.
  const root = feedRoot(xml);
  if (!root) throw new FeedError('That address is not an RSS or Atom feed.');
  const atom = root.atom;
  // Only the root element is read: anything after its closing tag is not part of the feed.
  const whole = stripComments(xml.slice(root.at));
  const end = rootEnd(maskCdata(whole), root.name);
  const text = whole.slice(0, end);
  // The header and items are found on the tags only, never on text inside CDATA or instructions.
  const seen = maskCdata(text);
  const blocks = elements(text, atom ? 'entry' : 'item').map((e) => e.body);
  const firstAt = tagAt(seen, atom ? 'entry' : 'item');
  const head = firstAt >= 0 ? text.slice(0, firstAt) : text;
  const title = tagText(head, ['title']);

  const items: FeedItem[] = [];
  const keys = new Set<string>();
  for (const block of blocks) {
    const itemTitle = tagText(block, ['title']);
    if (!itemTitle) continue;
    const link = itemLink(block, base);
    const publishedAt = when(block);
    const key = (tagText(block, atom ? ['id'] : ['guid'], true) ?? link ?? `${itemTitle}|${publishedAt ?? ''}`).slice(0, 2000);
    if (keys.has(key)) continue;
    keys.add(key);
    items.push({ key, title: itemTitle.slice(0, 300), link, publishedAt });
  }
  // Newest first. Items with no date keep the feed's own order, after the dated ones.
  const order = items.map((item, i) => ({ item, i }));
  order.sort((a, b) => {
    const ta = a.item.publishedAt ? Date.parse(a.item.publishedAt) : null;
    const tb = b.item.publishedAt ? Date.parse(b.item.publishedAt) : null;
    if (ta !== null && tb !== null && ta !== tb) return tb - ta;
    if ((ta === null) !== (tb === null)) return ta === null ? 1 : -1;
    return a.i - b.i;
  });
  return { title: title ? title.slice(0, 200) : null, items: order.slice(0, MAX_ITEMS).map((o) => o.item) };
}

/** The draft's words: the item's title, a blank for the line about it, and its link. */
export function draftCaption(item: Pick<FeedItem, 'title' | 'link'>): string {
  return [item.title, blank('one line on why it is worth reading'), item.link].filter(Boolean).join('\n\n');
}
