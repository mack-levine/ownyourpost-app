// Reads a public product page the owner pasted. Social sites are refused:
// this is not a research scraper. Private and link-local addresses are refused.

const BLOCKED_HOST = [
  /(^|\.)tiktok\.com$/i,
  /(^|\.)instagram\.com$/i,
  /(^|\.)facebook\.com$/i,
  /(^|\.)fb\.com$/i,
  /(^|\.)threads\.net$/i,
  /(^|\.)pinterest\.com$/i,
  /(^|\.)pin\.it$/i,
  /(^|\.)x\.com$/i,
  /(^|\.)twitter\.com$/i,
  /(^|\.)linkedin\.com$/i,
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)reddit\.com$/i,
  /(^|\.)localhost$/i,
  /(^|\.)local$/i,
];

function ipv4Blocked(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const n = m.slice(1).map((x) => Number(x));
  if (n.some((x) => x > 255)) return true;
  const [a, b] = n as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export class UrlRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlRefused';
  }
}

/** An https image address that is not a private host. Social CDNs are allowed; product-page import is stricter. */
export function isSafeImageUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (ipv4Blocked(host) || host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return false;
  return true;
}

/** A public http(s) page the owner is allowed to import. Throws UrlRefused otherwise. */
export function assertPublicProductUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UrlRefused('That address is not a full URL. Include https://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UrlRefused('Use an http or https address.');
  if (url.username || url.password) throw new UrlRefused('Take the username and password out of the address.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'metadata.google.internal' || host.endsWith('.internal')) throw new UrlRefused('That address is not a public page.');
  if (ipv4Blocked(host) || host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    throw new UrlRefused('That address is not a public page.');
  }
  if (BLOCKED_HOST.some((re) => re.test(host))) {
    throw new UrlRefused('Paste the product\'s own site. Slideshow Studio does not fetch TikTok, Instagram, Pinterest or other social sites. Upload screenshots and the caption instead.');
  }
  return url;
}

export interface ImportedPage {
  name: string;
  description: string;
  imageUrls: string[];
  finalUrl: string;
}

function meta(html: string, key: string): string {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0] ?? '';
  const alt = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${key}["']`, 'i');
  const content = /content=["']([^"']*)["']/i.exec(tag)?.[1] ?? alt.exec(html)?.[1] ?? '';
  return decode(content).trim();
}

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => {
      const c = Number(n);
      return c > 0 && c < 0x10ffff ? String.fromCodePoint(c) : '';
    });
}

export function parseProductHtml(html: string, pageUrl: string): ImportedPage {
  const title = decode(/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').trim();
  const h1 = decode(/<h1[^>]*>([^<]*)<\/h1>/i.exec(html)?.[1] ?? '').trim();
  const ogTitle = meta(html, 'og:title');
  const description = meta(html, 'og:description') || meta(html, 'description');
  const images = [meta(html, 'og:image'), meta(html, 'twitter:image')].filter(Boolean);
  let base: URL;
  try { base = new URL(pageUrl); } catch { base = new URL('https://example.invalid/'); }
  const imageUrls: string[] = [];
  for (const src of images) {
    try {
      const u = new URL(src, base);
      if (u.protocol === 'https:' && !BLOCKED_HOST.some((re) => re.test(u.hostname))) imageUrls.push(u.toString());
    } catch { /* skip a bad image address */ }
  }
  return {
    name: (ogTitle || h1 || title).slice(0, 120),
    description: description.slice(0, 600),
    imageUrls: [...new Set(imageUrls)].slice(0, 6),
    finalUrl: pageUrl,
  };
}

export interface FetchLike {
  (url: string, init?: { redirect?: 'manual'; headers?: Record<string, string>; signal?: AbortSignal }): Promise<{
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
  }>;
}

/** Fetches one public page, following at most three redirects that still pass the same checks. */
export async function importProductUrl(raw: string, fetchImpl: FetchLike, timeoutMs = 8000): Promise<ImportedPage> {
  let current = assertPublicProductUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let html: string;
    try {
      const res = await fetchImpl(current.toString(), {
        redirect: 'manual',
        headers: { accept: 'text/html', 'user-agent': 'OwnYourPostSlideshow/1.0' },
        signal: ctrl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new UrlRefused('The page redirected without a destination.');
        current = assertPublicProductUrl(new URL(loc, current).toString());
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw new UrlRefused(`The page answered ${res.status}. Nothing was saved.`);
      html = (await res.text()).slice(0, 1_000_000);
    } finally {
      clearTimeout(timer);
    }
    return parseProductHtml(html, current.toString());
  }
  throw new UrlRefused('The page redirected too many times.');
}
