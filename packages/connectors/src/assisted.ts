// Assisted posting: links that open a platform's own compose screen with the caption filled in.
// These are the platforms' public share links, not their APIs: free, no login token, and the owner
// presses Post themselves. Media can't be attached this way; the owner adds it in the app.
// Checked 2026-10-31; see docs/platforms/<platform>.md.
import type { Platform } from './types';

const COMPOSE: Partial<Record<Platform, (text: string) => string>> = {
  x: (text) => `https://x.com/intent/post?text=${encodeURIComponent(text)}`,
  bluesky: (text) => `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`,
  threads: (text) => `https://www.threads.net/intent/post?text=${encodeURIComponent(text)}`,
};

/** A link that opens the platform's compose screen with `text` filled in, or null where none exists (copy instead). */
export function composeLink(platform: Platform, text: string): string | null {
  return COMPOSE[platform]?.(text) ?? null;
}
