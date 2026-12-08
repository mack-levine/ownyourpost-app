'use client';

import Link from 'next/link';
import { useEffect } from 'react';

// Shown when a page or action throws. The details go to the server log; the person gets a way forward.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main id="main" className="shell">
      <section className="card" role="alert">
        <h1>Something went wrong</h1>
        <p className="muted">
          Try again. If it keeps happening, reload the page. If you were changing something your role in this
          business doesn’t allow, ask the owner.
        </p>
        {error.digest && <p className="muted">Reference: {error.digest}</p>}
        <div className="row">
          <button type="button" onClick={reset}>Try again</button>
          <Link className="button secondary" href="/">All businesses</Link>
        </div>
      </section>
    </main>
  );
}
