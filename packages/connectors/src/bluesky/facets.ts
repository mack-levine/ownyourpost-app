// Rich-text facets for app.bsky.feed.post. Offsets are UTF-8 byte positions, end-exclusive, non-overlapping
// (docs/platforms/bluesky.md). Bluesky does not detect links or mentions server-side; we must.
import { findUrls, graphemeLength } from '../validate';

export type FacetFeature =
  | { $type: 'app.bsky.richtext.facet#link'; uri: string }
  | { $type: 'app.bsky.richtext.facet#mention'; did: string }
  | { $type: 'app.bsky.richtext.facet#tag'; tag: string };

export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: FacetFeature[];
}

const encoder = new TextEncoder();
const bytesBefore = (text: string, i: number) => encoder.encode(text.slice(0, i)).length;

// A handle is a domain name: at least two labels, ending in a letter label.
const MENTION_RE = /(^|[\s(])@((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)/g;
const TAG_RE = /(^|\s)[#＃]([^\s#＃]*[^\d\s\p{P}#＃][^\s#＃]*)/gu;
const TRAILING_PUNCT = /\p{P}+$/u;

export async function detectFacets(text: string, resolveHandle: (handle: string) => Promise<string | null>): Promise<Facet[]> {
  const spans: { start: number; end: number; feature: FacetFeature }[] = [];

  for (const u of findUrls(text)) {
    const uri = /^https?:\/\//i.test(u.url) ? u.url : `https://${u.url}`;
    spans.push({ start: u.start, end: u.end, feature: { $type: 'app.bsky.richtext.facet#link', uri } });
  }

  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[2]!.replace(/\.$/, '');
    const start = (m.index ?? 0) + m[1]!.length;
    const did = await resolveHandle(handle.toLowerCase());
    if (did) spans.push({ start, end: start + 1 + handle.length, feature: { $type: 'app.bsky.richtext.facet#mention', did } });
  }

  for (const m of text.matchAll(TAG_RE)) {
    const tag = m[2]!.replace(TRAILING_PUNCT, '');
    if (!tag || graphemeLength(tag) > 64 || encoder.encode(tag).length > 640) continue;
    const start = (m.index ?? 0) + m[1]!.length;
    spans.push({ start, end: start + 1 + tag.length, feature: { $type: 'app.bsky.richtext.facet#tag', tag } });
  }

  // Earliest wins; anything overlapping an earlier span (a "#" inside a URL, say) is dropped.
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Facet[] = [];
  let lastEnd = -1;
  for (const s of spans) {
    if (s.start < lastEnd) continue;
    out.push({ index: { byteStart: bytesBefore(text, s.start), byteEnd: bytesBefore(text, s.end) }, features: [s.feature] });
    lastEnd = s.end;
  }
  return out;
}
