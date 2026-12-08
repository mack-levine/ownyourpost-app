import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Not found' };

export default function NotFound() {
  return (
    <main id="main" className="shell">
      <section className="card">
        <h1>We can’t find that page</h1>
        <p className="muted">It may have been removed, or it belongs to a business you’re not a member of.</p>
        <div className="row"><Link className="button" href="/">All businesses</Link></div>
      </section>
    </main>
  );
}
