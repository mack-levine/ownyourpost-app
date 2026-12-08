// Photos on a post are stored privately. post_targets.media holds each photo's details with no link
// (migration 0015); just before a connector posts, this signs a fresh link for every photo, so a link
// never sits in the database and never runs out before the platform has read the photo.
import type { Connector, PublishResult, Rendition, TargetInput } from '@sentstamp/connectors';

/**
 * Asset ids -> signed links. A missing id means the photo is gone from storage; a throw means storage or
 * the database could not answer just now.
 */
export type SignMedia = (assetIds: string[]) => Promise<Map<string, string>>;

export async function withLinks(media: Rendition[], sign: SignMedia): Promise<Rendition[] | null> {
  if (!media.length) return media;
  const links = await sign([...new Set(media.map((m) => m.assetId))]);
  const out: Rendition[] = [];
  for (const m of media) {
    const url = links.get(m.assetId);
    if (!url) return null;
    out.push({ ...m, url });
  }
  return out;
}

const UNREACHABLE: PublishResult = {
  ok: false,
  error: {
    class: 'retryable', code: 'media.unreachable', mayHavePublished: false, retryAfterMs: 60_000,
    ownerMessage: 'Own Your Post could not reach its photo storage just now, so nothing was posted.',
    ownerAction: 'Nothing to do: Own Your Post tries again shortly.',
  },
};

const MISSING: PublishResult = {
  ok: false,
  error: {
    class: 'user_fixable', code: 'media.missing', mayHavePublished: false,
    ownerMessage: 'A photo on this post could not be found in Own Your Post’s storage, so nothing was posted.',
    ownerAction: 'Edit the post to pick the photo again, or post it by hand and press Mark as posted.',
  },
};

/** The same connector, except that publish() first gives every photo a fresh link. */
export function signingMedia(conn: Connector, sign: SignMedia): Connector {
  const publish = async (creds: Parameters<Connector['publish']>[0], target: TargetInput, key: string): Promise<PublishResult> => {
    let media: Rendition[] | null;
    try {
      media = await withLinks(target.media, sign);
    } catch {
      return UNREACHABLE; // nothing was sent to the platform
    }
    if (!media) return MISSING;
    return conn.publish(creds, { ...target, media }, key);
  };
  return new Proxy(conn, {
    get(t, prop) {
      if (prop === 'publish') return publish;
      const v = Reflect.get(t, prop, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}
