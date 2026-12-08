const COLORS = ['#2347c5', '#c5472f', '#1d7a5a', '#7a3fd0', '#b0306a', '#0e7490', '#a16207', '#4b5563'];

/**
 * A business's color from its place among its organization's businesses, in the order they were made
 * (0 for the first; migration 0022, workspace_order). The place is a fact about the business, so every
 * teammate sees the same color, no two of an organization's first eight businesses share one, and adding
 * a business never changes an older one's color.
 */
export function colorForPlace(place: number): string {
  return COLORS[((place % COLORS.length) + COLORS.length) % COLORS.length]!;
}

/** A fallback color from the id alone, for the rare place that has no list of businesses to hand. */
export function businessColor(workspaceId: string): string {
  let h = 0;
  for (const ch of workspaceId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}
