// Tagging people. A post's words hold a tag as @[Name], where Name is someone on the business's People list.
// When the post goes out, each platform gets that person's own handle there (@jane on X, @jane.bsky.social on
// Bluesky, u/jane on Reddit). Where the person has no handle, or the platform has no way to tag by text,
// the tag becomes their plain name. Nothing else in the words changes, so every platform still says the same thing.
// Safe for the browser: no imports.

/** @[Name]: a name of 1 to 60 characters with no brackets or line breaks. */
export const TAG_RE = /@\[([^[\]\n]{1,60})\]/g;

/** What a handle in the words does on each platform (checked 2026-12-17; see docs/platforms/tagging.md). */
export const TAG_PLATFORMS = {
  x: 'link',            // X links @username and notifies them
  instagram: 'link',    // a caption @mention links and notifies (up to 20 a post)
  threads: 'link',      // linked once published (the Threads API docs don't describe it; schedulers report it)
  bluesky: 'link',      // Own Your Post turns @handle into a Bluesky mention itself (rich-text facet)
  tiktok: 'link',       // TikTok's API: "mentions (@) are recognized when separated by spaces or line breaks"
  mastodon: 'link',     // @user@server, found by the account's server
  youtube: 'text',      // YouTube links @handles in descriptions; not confirmed for API uploads
  telegram: 'text',     // a public @username shows as a link in the channel
  reddit: 'text',       // u/name, hand-posted
} as const;
export type TagPlatform = keyof typeof TAG_PLATFORMS;

export const isTagPlatform = (p: string): p is TagPlatform => Object.prototype.hasOwnProperty.call(TAG_PLATFORMS, p);

const RULES: Record<TagPlatform, RegExp> = {
  x: /^[A-Za-z0-9_]{1,15}$/,
  instagram: /^[A-Za-z0-9._]{1,30}$/,
  threads: /^[A-Za-z0-9._]{1,30}$/,
  tiktok: /^[A-Za-z0-9._]{2,24}$/,
  youtube: /^[A-Za-z0-9._-]{3,30}$/,
  // A domain name: two or more labels, ending in a letter label.
  bluesky: /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/,
  mastodon: /^[A-Za-z0-9_]{1,30}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/,
  telegram: /^[A-Za-z0-9_]{5,32}$/,
  reddit: /^[A-Za-z0-9_-]{3,20}$/,
};

/** Example handles, shown as placeholders on the People page. */
export const HANDLE_EXAMPLES: Record<TagPlatform, string> = {
  x: 'janedoe', instagram: 'jane.doe', threads: 'jane.doe', bluesky: 'jane.bsky.social', tiktok: 'janedoe',
  youtube: 'janedoe', mastodon: 'jane@mastodon.social', telegram: 'janedoe', reddit: 'janedoe',
};

/**
 * A handle as typed (with or without @, a profile link, u/ for Reddit) in the form it is saved, or null if it
 * can't be a handle on that platform. An empty entry gives ''.
 */
export function cleanHandle(platform: TagPlatform, raw: string): string | null {
  let h = raw.trim();
  if (!h) return '';
  // A pasted profile link: keep its last part (bsky.app/profile/jane.bsky.social, youtube.com/@jane, x.com/jane).
  if (/^https?:\/\//i.test(h)) {
    try {
      const u = new URL(h);
      const segs = u.pathname.split('/').filter(Boolean);
      if (platform === 'mastodon' && segs[0]?.startsWith('@')) h = `${segs[0].slice(1)}@${u.hostname}`;
      else h = segs[segs.length - 1] ?? '';
    } catch { return null; }
  }
  if (platform === 'reddit') h = h.replace(/^\/?u\//i, '');
  h = h.replace(/^@/, '');
  if (platform === 'bluesky' || platform === 'mastodon') h = h.toLowerCase();
  return RULES[platform].test(h) ? h : null;
}

/** How a saved handle is written in the words on that platform. */
export function mentionText(platform: TagPlatform, handle: string): string {
  return platform === 'reddit' ? `u/${handle}` : `@${handle}`;
}

export const tagKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/** Every name tagged in the words, in order, each once, as written. */
export function taggedNames(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(TAG_RE)) {
    const name = m[1]!.trim();
    if (name && !seen.has(tagKey(name))) { seen.add(tagKey(name)); out.push(name); }
  }
  return out;
}

export interface TaggedPerson { name: string; handles: Partial<Record<string, string>> }

/** One platform's handles by name key, for resolveTags. */
export function handlesFor(people: readonly TaggedPerson[], platform: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const p of people) {
    const h = Object.prototype.hasOwnProperty.call(p.handles, platform) ? p.handles[platform] : undefined;
    if (typeof h === 'string' && h) out[tagKey(p.name)] = h;
  }
  return out;
}

/**
 * The words as they go out on `platform`: each @[Name] becomes that person's handle there, or their plain name.
 * `handles` maps a name key (tagKey) to the saved handle on this platform.
 */
export function resolveTags(text: string, platform: string, handles: Readonly<Record<string, string>> | null | undefined): string {
  if (!text.includes('@[')) return text;
  return text.replace(TAG_RE, (_whole, raw: string) => {
    const name = raw.trim();
    if (!name) return _whole;
    // Own keys only: a name like "constructor" must not find something every object has.
    const key = tagKey(name);
    const saved = handles && Object.prototype.hasOwnProperty.call(handles, key) ? handles[key] : undefined;
    if (typeof saved === 'string' && saved && isTagPlatform(platform)) {
      const h = cleanHandle(platform, saved);
      if (h) return mentionText(platform, h);
    }
    return name;
  });
}

/** resolveTags over a thread's parts. */
export const resolveParts = (parts: readonly string[], platform: string, handles: Readonly<Record<string, string>> | null | undefined) =>
  parts.map((p) => resolveTags(p, platform, handles));
