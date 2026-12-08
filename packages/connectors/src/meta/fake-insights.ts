// The insights answer Meta's docs show for one post (Instagram media, Threads media and Facebook post
// insights all share it, read 2026-12-02): one row per metric asked for that has a value, period "lifetime".
// A metric the post has no number for is left out, as Meta does ("an empty data set, not 0").

export interface FakeInsights {
  /** Numbers by post id, then by metric name. */
  numbers: Map<string, Record<string, number>>;
  /** False: insights are refused with Meta's permission error (#10), as for a sign-in without the insights permission. */
  granted: boolean;
}

export const newInsights = (): FakeInsights => ({ numbers: new Map(), granted: true });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function insightsAnswer(store: FakeInsights, postId: string, metricParam: string | null | undefined, valid: readonly string[]): Response {
  if (!store.granted) return json(403, { error: { message: '(#10) Application does not have permission for this action', type: 'OAuthException', code: 10 } });
  const asked = (metricParam ?? '').split(',').filter(Boolean);
  if (!asked.length) return json(400, { error: { message: '(#100) The parameter metric is required', type: 'OAuthException', code: 100 } });
  const bad = asked.find((m) => !valid.includes(m));
  if (bad) return json(400, { error: { message: `(#100) metric[0] must be one of the following values: ${valid.join(', ')}`, type: 'OAuthException', code: 100 } });
  const have = store.numbers.get(postId) ?? {};
  return json(200, {
    data: asked.filter((m) => have[m] !== undefined).map((m) => ({
      name: m, period: 'lifetime', values: [{ value: have[m] }], title: m, description: `The number of ${m} on your post.`, id: `${postId}/insights/${m}/lifetime`,
    })),
  });
}
