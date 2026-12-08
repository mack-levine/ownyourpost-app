import 'server-only';
import { UrlRefused } from '@sentstamp/slideshow';
import { safeGet } from '@/lib/safe-fetch';
import { adminClient } from '@/lib/supabase/admin';
import { draftCaption, FeedError, parseFeed, type ParsedFeed } from '@/lib/rss';

// Reads one feed through safe-fetch (public addresses only, size and time capped) and hands its items to
// rss_record (migration 0040), which makes a draft for each new one. Redirects are followed by hand, at most
// three, and each hop is checked again. A failure is recorded on the feed with a sentence a person can act on.

const MAX_BYTES = 2_000_000;
const TOTAL_MS = 15_000;
const ACCEPT = 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5';

export async function readFeed(address: string): Promise<ParsedFeed> {
  const deadline = Date.now() + TOTAL_MS;
  let url: URL;
  try { url = new URL(address); } catch { throw new FeedError('That is not a web address.'); }
  for (let hop = 0; hop <= 3; hop++) {
    const res = await safeGet(url, { maxBytes: MAX_BYTES, deadline, accept: ACCEPT });
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.location;
      if (!to || hop === 3) throw new FeedError('The feed address sends readers elsewhere too many times.');
      url = new URL(Array.isArray(to) ? to[0]! : to, url);
      continue;
    }
    if (res.status === 404 || res.status === 410) throw new FeedError('The feed address answered “not found”. Check it on the site.');
    if (res.status < 200 || res.status >= 300) throw new FeedError(`The feed answered with an error (${res.status}). Own Your Post tries again later.`);
    return parseFeed(res.body.toString('utf8'), url.toString());
  }
  throw new FeedError('The feed could not be read.');
}

const message = (e: unknown) =>
  e instanceof FeedError || e instanceof UrlRefused ? e.message : 'The feed could not be read. Own Your Post tries again later.';

/** Reads a feed and records it. Returns how many drafts it made, or the reason it could not. */
export async function checkFeed(feed: { id: string; url: string }): Promise<{ ok: true; drafts: number } | { ok: false; message: string }> {
  const db = adminClient();
  let parsed: ParsedFeed;
  try {
    parsed = await readFeed(feed.url);
  } catch (e) {
    const text = message(e);
    await db.rpc('rss_failed', { p_feed_id: feed.id, p_message: text });
    return { ok: false, message: text };
  }
  const items = parsed.items.map((i) => ({ ...i, caption: draftCaption(i) }));
  const { data, error } = await db.rpc('rss_record', { p_feed_id: feed.id, p_title: parsed.title, p_items: items });
  if (error) {
    await db.rpc('rss_failed', { p_feed_id: feed.id, p_message: 'The feed was read, but its items could not be saved. Own Your Post tries again later.' });
    return { ok: false, message: 'The feed was read, but its items could not be saved.' };
  }
  // rss_record keeps the drafts it made before a failure and leaves the reason on the feed.
  const { data: after, error: readBack } = await db.from('rss_feeds').select('last_error').eq('id', feed.id).maybeSingle();
  if (readBack || !after) return { ok: false, message: 'The feed was read, but Own Your Post could not confirm the drafts were saved.' };
  const problem = feedProblem((after as { last_error: string | null }).last_error);
  if (problem) return { ok: false, message: problem };
  return { ok: true, drafts: typeof data === 'number' ? data : 0 };
}

/** What a feed's stored error means, in a sentence. Codes come from rss_record; sentences from this file. */
export function feedProblem(raw: string | null): string | null {
  if (!raw) return null;
  if (/not_allowed/.test(raw)) return 'The person who added this feed can no longer write posts here. Remove it and add it again.';
  if (/no_accounts|unknown_account/.test(raw)) return 'The accounts this feed was for were removed. Remove it and add it again with other accounts.';
  if (/platform_blocked/.test(raw)) return 'This business no longer posts to one of the feed’s platforms. Remove it and add it again.';
  if (/^[a-z_]+$/.test(raw)) return 'A draft could not be made. Own Your Post tries again later.';
  return raw;
}
