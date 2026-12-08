// Reads a Bluesky post's public counts (likes, replies, reposts, quotes and bookmarks) for the Results page's
// button, for posts someone marked as posted by hand. Bluesky has no analytics API; these are the counts anyone
// can see, from its public AppView (docs/platforms/bluesky.md, "post numbers"). The reading itself is the
// connector's, so the button and the automatic reads use the same fields. No sign-in is used and nothing is
// written to Bluesky.
import { BlueskyConnector, PUBLIC_APPVIEW, parsePostUri, xrpc, type Fetch } from '@sentstamp/connectors';
import { usableNumbers, type SavedNumber } from '@sentstamp/engine';

export interface BlueskyTarget { id: string; platformPostId: string | null; permalink: string | null }

const LINK = /^https:\/\/bsky\.app\/profile\/([^/?#]+)\/post\/([a-z0-9]+)\/?(?:[?#].*)?$/i;

/** The post's address on the network, from the id Own Your Post stored or from the link a person pasted. */
export async function postUri(t: BlueskyTarget, resolve: (handle: string) => Promise<string | null>): Promise<string | null> {
  if (t.platformPostId && parsePostUri(t.platformPostId)) return t.platformPostId;
  const m = t.permalink ? LINK.exec(t.permalink) : null;
  if (!m) return null;
  const actor = decodeURIComponent(m[1]!);
  const did = actor.startsWith('did:') ? actor : await resolve(actor.toLowerCase());
  return did ? `at://${did}/app.bsky.feed.post/${m[2]}` : null;
}

/** Public counts for each target that can be found, each with the Bluesky field it came from. A post that was deleted or never existed is left out. */
export async function readBlueskyNumbers(targets: BlueskyTarget[], http: Fetch = fetch): Promise<Map<string, SavedNumber[]>> {
  const api = { serviceUrl: PUBLIC_APPVIEW, fetch: http };
  const dids = new Map<string, string | null>();
  const resolve = async (handle: string) => {
    if (!dids.has(handle)) {
      dids.set(handle, await xrpc<{ did: string }>(api, 'com.atproto.identity.resolveHandle', { params: { handle }, timeoutMs: 10_000 }).then((r) => r.did, () => null));
    }
    return dids.get(handle)!;
  };
  const byUri = new Map<string, string[]>();
  for (const t of targets) {
    const uri = await postUri(t, resolve);
    if (uri) byUri.set(uri, [...(byUri.get(uri) ?? []), t.id]);
  }
  const out = new Map<string, SavedNumber[]>();
  if (!byUri.size) return out;
  const reader = new BlueskyConnector({ sessions: async () => { throw new Error('Reading public counts needs no sign-in'); }, fetch: http });
  const counts = await reader.fetchPostMetrics({ accountId: '', accessToken: async () => '' }, [...byUri.keys()]);
  for (const [uri, values] of Object.entries(counts)) {
    const numbers = usableNumbers(values);
    if (!numbers.length) continue;
    for (const id of byUri.get(uri) ?? []) out.set(id, numbers);
  }
  return out;
}
