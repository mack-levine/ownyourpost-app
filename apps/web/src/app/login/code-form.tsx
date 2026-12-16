'use client';

import { useState } from 'react';
import { browserClient } from '@/lib/supabase/browser';

// The code from the sign-in email, typed on the page that asked for it. The link opens in whatever browser the
// email app picks, which loses the page the person was headed to (an app's connect screen, say); the code keeps
// them in this browser. It runs in the browser so Supabase's per-address limits see the person's own address.
export function CodeForm({ email, next }: { email: string; next: string | null }) {
  const [state, setState] = useState<'idle' | 'busy' | 'wrong' | 'error'>('idle');
  return (
    <form
      className="card"
      method="post" // before the script loads, a submit must never put the code in the address
      onSubmit={async (e) => {
        e.preventDefault();
        const token = String(new FormData(e.currentTarget).get('code') ?? '').replace(/\s/g, '');
        if (!/^\d{6,10}$/.test(token)) return setState('wrong');
        setState('busy');
        try {
          const { error } = await browserClient().auth.verifyOtp({ email, token, type: 'email' });
          if (!error) return window.location.replace(next ?? '/');
          setState(error.status === 429 ? 'error' : 'wrong');
        } catch {
          setState('error');
        }
      }}
    >
      <label>
        Or type the code from the email
        <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={12} required aria-describedby="code-status" />
      </label>
      <button type="submit" disabled={state === 'busy'}>{state === 'busy' ? 'Signing in…' : 'Sign in with the code'}</button>
      <div id="code-status" role="status" aria-live="polite">
        {state === 'wrong' && <p className="notice bad">That code didn&apos;t work. Use the code in the newest email; each one works once, for an hour.</p>}
        {state === 'error' && <p className="notice bad">We could not sign you in. Wait a minute and try again.</p>}
      </div>
    </form>
  );
}
