'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { sendSignInLink, type LoginState } from './actions';
import { CodeForm } from './code-form';

export const NEXT_KEY = 'sentstamp.next';

export function LoginForm({ next, closed = false }: { next: string | null; closed?: boolean }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(sendSignInLink, { status: 'idle' });
  return (
    <>
    <form
      action={action} className="card" noValidate
      onSubmit={() => {
        // The page they were headed to, kept in this browser only. The emailed link can't carry it,
        // and if the email is opened somewhere else they simply land on the home page.
        try {
          if (next) localStorage.setItem(NEXT_KEY, next);
          else localStorage.removeItem(NEXT_KEY);
        } catch { /* private browsing: they land on the home page */ }
      }}
    >
      <input type="hidden" name="next" value={next ?? ''} />
      <label>
        Email
        <input
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          defaultValue={state.email}
          aria-invalid={state.status === 'invalid'}
          aria-describedby="login-status"
        />
      </label>
      <button type="submit" disabled={pending}>{pending ? 'Sending…' : 'Email me a sign-in link'}</button>
      <div id="login-status" role="status" aria-live="polite">
        {state.status === 'sent' && <p className="notice ok">If that address can sign in, a link is on its way. It works once and expires in an hour. Check spam if you don&apos;t see it in a minute.{closed && <> No account yet? You won&apos;t get a link. <Link href="/waitlist">Join the waitlist</Link> instead.</>}</p>}
        {state.status === 'invalid' && <p className="notice bad">Enter a full email address, like name@example.com.</p>}
        {state.status === 'error' && <p className="notice bad">We could not send the link. Wait a minute and try again.</p>}
        {state.status === 'rate_limited' && (
          <p className="notice bad">Too many sign-in emails were sent in the last hour. No new link went out; your older links won&apos;t work. Try again later.</p>
        )}
      </div>
    </form>
    {state.status === 'sent' && state.email && <CodeForm email={state.email} next={next} />}
    </>
  );
}
