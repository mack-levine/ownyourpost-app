import type { Metadata } from 'next';
import { brand } from '@/lib/brand';
import { safeNext } from '@/lib/next-path';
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
  return (
    <div className="site">
    <main id="main" className="shell narrow">
      <span className="brand" style={{ padding: 0 }}><Mark size={32} /> {name}</span>
      <h1>{password ? 'Sign in with a password' : 'Sign in'}</h1>
      {password ? <PasswordForm next={safeNext(next)} /> : (
        <>
          <p className="muted">Every social media post, for every business. We email you a sign-in link; there is no password to remember.</p>
          {error === 'link' && <p className="notice bad" role="alert">That sign-in link didn&apos;t work. Links work once and expire after an hour. Ask for a new one.</p>}
          <LoginForm next={safeNext(next)} />
        </>
      )}
    </main>
    <SiteFooter />
    </div>
  );
}
