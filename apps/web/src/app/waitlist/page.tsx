import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@/lib/brand';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { signupsClosed } from '@/lib/signups';
import { Mark } from '../ui/icons';
import { SiteFooter } from '../site-footer';
import { WaitlistForm } from './waitlist-form';

export const metadata: Metadata = { title: 'Join the waitlist' };
export const dynamic = 'force-dynamic';

const PLATFORMS = Object.entries(PLATFORM_LABELS).map(([id, label]) => ({ id, label }));

// While sign-ups are closed (migration 0063), "Start free" comes here instead of to /login.
export default async function WaitlistPage() {
  if (!(await signupsClosed())) redirect('/login');
  const { name } = brand();
  return (
    <div className="site site-public">
      <main id="main" className="shell narrow">
        <Link href="/" className="brand" style={{ padding: 0 }}><Mark size={32} /> {name}</Link>
        <h1>Join the waitlist</h1>
        <p className="muted">{name} isn’t open yet. I’m using it for my own businesses first. Join the waitlist and I’ll let you know when it opens.</p>
        <WaitlistForm platforms={PLATFORMS} />
        <p className="muted">Already have an account? <Link href="/login">Sign in</Link></p>
      </main>
      <SiteFooter />
    </div>
  );
}
