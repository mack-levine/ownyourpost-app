'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { safeNext } from '@/lib/next-path';
import { browserClient } from '@/lib/supabase/browser';
import { NEXT_KEY } from '../../login/login-form';

// Finishes an email-link sign-in. The link carries the session in the URL fragment, which never reaches
// a server, so this works in whichever browser opens the email, not only the one that asked for it.
export default function ConfirmPage() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const access_token = hash.get('access_token');
    const refresh_token = hash.get('refresh_token');
    history.replaceState(null, '', window.location.pathname); // drop the tokens from the address bar
    if (!access_token || !refresh_token) {
      setFailed(true);
      return;
    }
    browserClient().auth.setSession({ access_token, refresh_token }).then(({ error }) => {
      if (error) return setFailed(true);
      // Back to the page they were headed to when asked to sign in, if this is the browser that asked.
      let next: string | null = null;
      try {
        next = safeNext(localStorage.getItem(NEXT_KEY));
        localStorage.removeItem(NEXT_KEY);
      } catch { /* no storage: home page */ }
      window.location.replace(next ?? '/');
    });
  }, []);

  return (
    <main id="main" className="shell narrow">
      <section className="card">
        {failed ? (
          <>
            <h1>That sign-in link didn&apos;t work</h1>
            <p className="muted">Links work once and expire after an hour. Ask for a new one and use the newest email.</p>
            <div className="row"><Link className="button" href="/login">Get a new link</Link></div>
          </>
        ) : (
          <p role="status">Signing you in…</p>
        )}
      </section>
    </main>
  );
}
