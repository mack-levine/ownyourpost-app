'use client';

import { useState } from 'react';
import { browserClient } from '@/lib/supabase/browser';

// Password sign-in, for accounts an operator gave a password (such as a directory reviewer's demo login).
// Everyone else signs in by email link. It runs in the browser so Supabase's per-address limits see the
// person's own address, not the server's.
export function PasswordForm({ next }: { next: string | null }) {
  const [state, setState] = useState<'idle' | 'busy' | 'wrong' | 'error'>('idle');
  return (
    <form
      className="card"
      method="post" // before the script loads, a submit must never put the password in the address
      onSubmit={async (e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        setState('busy');
        try {
          const { error } = await browserClient().auth.signInWithPassword({
            email: String(form.get('email') ?? '').trim(),
            password: String(form.get('password') ?? ''),
          });
          if (!error) return window.location.replace(next ?? '/');
          setState(error.code === 'invalid_credentials' ? 'wrong' : 'error');
        } catch {
          setState('error');
        }
      }}
    >
      <label>
        Email
        <input name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required aria-describedby="password-status" />
      </label>
      <button type="submit" disabled={state === 'busy'}>{state === 'busy' ? 'Signing in…' : 'Sign in'}</button>
      <div id="password-status" role="status" aria-live="polite">
        {state === 'wrong' && <p className="notice bad">That email and password don&apos;t match an account with a password. Most accounts sign in by email link instead.</p>}
        {state === 'error' && <p className="notice bad">We could not sign you in. Wait a minute and try again.</p>}
      </div>
    </form>
  );
}
