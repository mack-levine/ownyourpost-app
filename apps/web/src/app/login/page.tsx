import type { Metadata } from 'next';
import { brand } from '@/lib/brand';
import { safeNext } from '@/lib/next-path';
import { Mark } from '../ui/icons';
import { SiteFooter } from '../site-footer';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { next, error } = await searchParams;
  const { name } = brand();
  return (
    <div className="site">
    <main id="main" className="shell narrow">
      <span className="brand" style={{ padding: 0 }}><Mark size={32} /> {name}</span>
      <h1>Sign in</h1>
      <p className="muted">Every social media post, for every business. We email you a sign-in link; there is no password to remember.</p>
      {error === 'link' && <p className="notice bad" role="alert">That sign-in link didn&apos;t work. Links work once and expire after an hour. Ask for a new one.</p>}
      <LoginForm next={safeNext(next)} />
    </main>
    <SiteFooter />
    </div>
  );
}
