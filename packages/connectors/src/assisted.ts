// Posting by hand: where one tap takes the owner. Where the platform has a public share link, it opens the
// platform's own compose screen with the words filled in; elsewhere it opens the platform's own create page
// and the app copies the words and saves the photos first. These are the platforms' public links, not their
// APIs: no login token, and the owner presses Post themselves. Checked against each platform's docs 2026-12-14.
import type { Platform } from './types';

export interface HandOffInput {
  text: string;
  /** The account's handle. Mastodon uses it to find the account's own server. */
  handle?: string | null;
  /** A public link to the post's first photo. Pinterest pins it from there. */
  photoUrl?: string | null;
}

export interface HandOffLink {
  url: string;
  /** True when the link fills the words in; otherwise the owner pastes the copied words. */
  filled: boolean;
}

const q = encodeURIComponent;

/** The server in a Mastodon handle like "name@mastodon.social" or "@name@mastodon.social". */
function mastodonServer(handle: string | null | undefined): string | null {
  const parts = (handle ?? '').trim().split('@').filter(Boolean);
  const host = parts.length >= 2 ? parts.at(-1)!.toLowerCase() : '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

const FILLED: Partial<Record<Platform, (p: HandOffInput) => string | null>> = {
  x: (p) => `https://x.com/intent/tweet?text=${q(p.text)}`,
  bluesky: (p) => `https://bsky.app/intent/compose?text=${q(p.text)}`,
  threads: (p) => `https://www.threads.com/intent/post?text=${q(p.text)}`,
  mastodon: (p) => {
    const server = mastodonServer(p.handle);
    // No server in the handle: Mastodon's own share page asks which server.
    return server ? `https://${server}/share?text=${q(p.text)}` : `https://share.joinmastodon.org/#text=${q(p.text)}`;
  },
  // Telegram's share link needs a link: the first one in the words, or else the words themselves.
  telegram: (p) => {
    const link = /https?:\/\/\S+/.exec(p.text)?.[0];
    const rest = link ? p.text.replace(link, '').trim() : '';
    return `https://t.me/share/url?url=${q(link ?? p.text)}${rest ? `&text=${q(rest)}` : ''}`;
  },
  // Pinterest pins a picture, so it needs one.
  pinterest: (p) => (p.photoUrl ? `https://www.pinterest.com/pin/create/button/?media=${q(p.photoUrl)}&description=${q(p.text)}` : null),
};

// No official way to fill the words in (Facebook's rules forbid it; LinkedIn's share link takes only a
// web address): the platform's own page for making a post.
const CREATE_PAGE: Record<Platform, string> = {
  instagram: 'https://www.instagram.com/',
  facebook_page: 'https://www.facebook.com/',
  threads: 'https://www.threads.com/',
  tiktok: 'https://www.tiktok.com/upload',
  youtube: 'https://www.youtube.com/upload',
  pinterest: 'https://www.pinterest.com/pin-builder/',
  linkedin: 'https://www.linkedin.com/feed/',
  x: 'https://x.com/',
  bluesky: 'https://bsky.app/',
  google_business: 'https://business.google.com/',
  mastodon: 'https://joinmastodon.org/',
  telegram: 'https://web.telegram.org/',
  discord: 'https://discord.com/app',
  slack: 'https://app.slack.com/client',
  // No way to fill the words in: Substack has no share-to-Notes link; Reddit's submit page is where a post starts.
  substack: 'https://substack.com/notes',
  reddit: 'https://www.reddit.com/submit',
};

/** Where "Post it yourself" takes the owner on this platform. */
export function handOffLink(platform: Platform, p: HandOffInput): HandOffLink {
  const filled = FILLED[platform]?.(p) ?? null;
  return filled ? { url: filled, filled: true } : { url: CREATE_PAGE[platform], filled: false };
}

/** A link that opens the platform's compose screen with `text` filled in, or null where none exists (copy instead). */
export function composeLink(platform: Platform, text: string): string | null {
  const l = handOffLink(platform, { text });
  return l.filled ? l.url : null;
}
