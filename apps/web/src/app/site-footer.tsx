import Link from 'next/link';
import { brand } from '@/lib/brand';
import { signupsClosed } from '@/lib/signups';

/** The top bar's right side on public pages: one button, and signing in as a quiet link next to it. */
export async function SiteActions() {
  const closed = await signupsClosed();
  return (
    <div className="site-actions">
      <Link className="site-signin" href="/login">Sign in</Link>
      <StartButton closed={closed} />
    </div>
  );
}

/** "Start free" while anyone may make an account; "Join the waitlist" while sign-ups are closed (migration 0063). */
export function StartButton({ closed, large = false }: { closed: boolean; large?: boolean }) {
  const cls = large ? 'button lg' : 'button';
  return closed
    ? <Link className={cls} href="/waitlist">Join the waitlist</Link>
    : <Link className={cls} href="/login">Start free</Link>;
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
