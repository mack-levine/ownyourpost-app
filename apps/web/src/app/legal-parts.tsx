import { LEGAL, legalFinal } from '@/lib/legal';

/** A fact only the owner can supply. Until it is filled, the page shows a marked blank in its place. */
export function Fill({ value, blank }: { value: string | number; blank: string }) {
  const text = typeof value === 'number' ? (value > 0 ? String(value) : '') : value.trim();
  if (text) return <>{text}</>;
  return <mark>[{blank}]</mark>;
}

/** Shown on Terms and Privacy until the owner has approved the text and every blank is filled. */
export function DraftNotice() {
  if (legalFinal()) return null;
  return <p className="notice warn" role="note">Draft. This page has not been reviewed by a lawyer yet and is not final.</p>;
}

export function LastUpdated() {
  return <p className="muted">Last updated <Fill value={LEGAL.updated} blank="date" />.</p>;
}
