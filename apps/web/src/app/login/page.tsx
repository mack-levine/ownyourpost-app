import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { safeNext } from '@/lib/next-path';
import { signupsClosed } from '@/lib/signups';
import { Mark } from '../ui/icons';
import { SiteFooter } from '../site-footer';
import { LoginForm } from './login-form';
import { PasswordForm } from './password-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { next, error, with: method } = await searchParams;
  const { name } = brand();
  // /login?with=password: only for accounts an operator gave a password, such as a reviewer's demo login.
  const password = method === 'password';
  const closed = await signupsClosed();
  return (
    <div className="site site-public">
    <main id="main" className="shell narrow">
      <Link href="/" className="brand" style={{ padding: 0 }}><Mark size={32} /> {name}</Link>
      <h1>{password ? 'Sign in with a password' : 'Sign in'}</h1>
      {password ? <PasswordForm next={safeNext(next)} /> : (
        <>
          <p className="muted">Enter your email and we’ll send you a link to sign in. There’s no password to remember.</p>
          {error === 'link' && <p className="notice bad" role="alert">That sign-in link didn&apos;t work. Links work once and expire after an hour. Ask for a new one.</p>}
          <LoginForm next={safeNext(next)} closed={closed} />
          {closed && <p className="muted">New here? {name} isn’t open yet. <Link href="/waitlist">Join the waitlist</Link> and I’ll let you know when it is.</p>}
        </>
      )}
    </main>
    <SiteFooter />
    </div>
  );
}
