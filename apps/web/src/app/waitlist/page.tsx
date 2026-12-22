import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@/lib/brand';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { signupsClosed } from '@/lib/signups';
import { appOrigin } from '@/lib/platform-apps';
import { Mark } from '../ui/icons';
import { SiteFooter } from '../site-footer';
import { WaitlistForm } from './waitlist-form';

const DESCRIPTION = 'Write a post once. Instagram, Threads, YouTube, X, Bluesky, Telegram, Discord and Slack post by themselves; on TikTok, Facebook, LinkedIn and others, we remind you. Join the waitlist to hear when it opens.';

// Kept out of search (the home page is the page to find), but a shared link to it still shows a card with the share image.
export async function generateMetadata(): Promise<Metadata> {
  const { name, origin } = brand();
  const site = await appOrigin().catch(() => origin);
  const image = { url: `${site}/og.png`, width: 1200, height: 630, alt: `${name}: write it once, post it everywhere.` };
  const title = `Join the ${name} waitlist`;
  return {
    title: 'Join the waitlist',
    description: DESCRIPTION,
    openGraph: { title, description: DESCRIPTION, type: 'website', siteName: name, url: `${site}/waitlist`, images: [image] },
    twitter: { card: 'summary_large_image', title, description: DESCRIPTION, images: [image] },
  };
}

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
