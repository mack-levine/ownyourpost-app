// Links that stay the same for a while, so the browser keeps the photo or video it already has. A new link for
// the same file looks like a new file, and the browser downloads it all over again.

/** How long everyone is given the same link to a file. */
export const LINK_WINDOW_SEC = 6 * 60 * 60;
/** A link outlives its window, so one handed out in the window's last second still works for a whole window. */
export const LINK_TTL_SEC = 2 * LINK_WINDOW_SEC;

/** The window a moment falls in. Part of the saved link's name, so a link from an earlier window is never reused. */
export const linkWindow = (nowMs: number) => Math.floor(nowMs / 1000 / LINK_WINDOW_SEC);

type SignMany = (keys: string[]) => Promise<Map<string, string>>;

/** Signs one file at a time for the caller, but sends everything asked for within a few milliseconds in one storage call. */
export function batchSigner(signMany: SignMany, waitMs = 5): (key: string) => Promise<string> {
  let waiting: Map<string, { ok: (url: string) => void; bad: (e: unknown) => void }[]> | null = null;
  const flush = async () => {
    const batch = waiting!;
    waiting = null;
    try {
      const urls = await signMany([...batch.keys()]);
      for (const [key, asks] of batch) {
        const url = urls.get(key);
        for (const a of asks) if (url) a.ok(url); else a.bad(new Error('storage gave no link'));
      }
    } catch (e) {
      for (const asks of batch.values()) for (const a of asks) a.bad(e);
    }
  };
  return (key) => new Promise((ok, bad) => {
    if (!waiting) {
      waiting = new Map();
      setTimeout(flush, waitMs);
    }
    waiting.set(key, [...(waiting.get(key) ?? []), { ok, bad }]);
  });
}

/** A link for each key. A file storage has no link for is left out, and asked for again next time. */
export async function linksFor(keys: string[], link: (key: string, window: number) => Promise<string>, nowMs = Date.now()): Promise<Map<string, string>> {
  const window = linkWindow(nowMs);
  const unique = [...new Set(keys)];
  const got = await Promise.allSettled(unique.map((k) => link(k, window)));
  return new Map(got.flatMap((r, i) => (r.status === 'fulfilled' ? [[unique[i]!, r.value] as const] : [])));
}
