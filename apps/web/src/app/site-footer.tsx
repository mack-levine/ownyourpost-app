import Link from 'next/link';
import { brand } from '@/lib/brand';

/** The top bar's right side on public pages: one button, and signing in as a quiet link next to it. */
export function SiteActions() {
  return (
    <div className="site-actions">
      <Link className="site-signin" href="/login">Sign in</Link>
      <Link className="button" href="/login">Start free</Link>
    </div>
  );
}

/** Public pages share this. A platform review looks for privacy and terms from the site, not only from the app. */
export function SiteFooter() {
  const { name, supportEmail, directoryUrl } = brand();
  return (
    <footer className="site-foot">
      <span>{name}</span>
      <nav aria-label="Site">
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        {directoryUrl && <a href={directoryUrl}>MCP directory listing</a>}
        {supportEmail && <a href={`mailto:${supportEmail}`}>{supportEmail}</a>}
      </nav>
    </footer>
  );
}
