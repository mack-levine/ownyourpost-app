import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { isOperator } from '@/lib/platform-apps';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { signupsClosed } from '@/lib/signups';
import { adminClient } from '@/lib/supabase/admin';
import { ConfirmSubmit } from '../../confirm-submit';
import { letIn, setSignups } from './actions';

export const metadata: Metadata = { title: 'Waitlist' };
export const dynamic = 'force-dynamic';

const LIMIT = 1000;

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  let_in: { kind: 'ok', text: 'Done. They can sign in at /login now and get a sign-in link. Then add them to a business on its Members page.' },
  bad_email: { kind: 'bad', text: 'That is not a full email address. Nothing changed.' },
  opened: { kind: 'ok', text: 'Sign-up is open. Anyone can make an account again.' },
  closed: { kind: 'ok', text: 'Sign-up is closed. New people see the waitlist.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' },
};

interface Entry { id: string; name: string; email: string; platforms: string[]; businesses: string | null; created_at: string; let_in_at: string | null }

// For the person who runs this copy of Own Your Post. Anyone else gets "not found".
export default async function WaitlistAdminPage({ searchParams }: PageProps<'/setup/waitlist'>) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  const { notice } = await searchParams;
  const [closed, { data, error }] = await Promise.all([
    signupsClosed(),
    adminClient().from('waitlist').select('id, name, email, platforms, businesses, created_at, let_in_at')
      .order('created_at', { ascending: false }).limit(LIMIT),
  ]);
  const entries = (data ?? []) as Entry[];
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const label = (p: string) => PLATFORM_LABELS[p as keyof typeof PLATFORM_LABELS] ?? p;
  const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  return (
    <main id="main" className="shell">
      <Link href="/setup" className="muted back">← Setup</Link>
      <h1>Waitlist</h1>
      {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}

      <section className="card stack">
        <h2>{closed ? 'Sign-up is closed' : 'Sign-up is open'}</h2>
        <p className="muted">
          {closed
            ? 'New people get the waitlist. Everyone who already has an account signs in as usual, and so does anyone you let in below.'
            : 'Anyone can make an account at /login.'}
        </p>
        <form action={setSignups.bind(null, closed)}>
          {closed
            ? <ConfirmSubmit small label="Open sign-up to everyone" confirmLabel="Yes, open it" keepLabel="Keep it closed" question="Open sign-up? Anyone will be able to make an account." />
            : <button type="submit" className="sm">Close sign-up and show the waitlist</button>}
        </form>
      </section>

      <section className="card stack">
        <h2>Let someone in</h2>
        <p className="muted">For a teammate or a waitlist person you want in now. They sign in at /login with this address.</p>
        <form action={letIn} className="row">
          <input name="email" type="email" required placeholder="name@example.com" aria-label="Email address to let in" autoCapitalize="none" spellCheck={false} />
          <button type="submit" className="sm">Let in</button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="list-title">
        <h2 id="list-title">{entries.length === 1 ? '1 person' : `${entries.length.toLocaleString('en-US')}${entries.length >= LIMIT ? '+' : ''} people`} on the list</h2>
        {error && <p className="notice bad" role="alert">We could not load the list. Refresh to try again.</p>}
        {entries.length === 0 ? <p className="muted">Nobody yet.</p> : (
          <ul className="list">
            {entries.map((e) => (
              <li key={e.id} className="stack" style={{ gap: 4, padding: '10px 0' }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{e.name}</strong>
                  <span className="muted small">{when(e.created_at)}</span>
                </div>
                <a href={`mailto:${e.email}`}>{e.email}</a>
                {e.platforms.length > 0 && <span className="muted small">Posts on {e.platforms.map(label).join(', ')}</span>}
                {e.businesses && <span className="small">{e.businesses}</span>}
                {e.let_in_at
                  ? <span className="chip green">Let in {when(e.let_in_at)}</span>
                  : (
                    <form action={letIn}>
                      <input type="hidden" name="email" value={e.email} />
                      <button type="submit" className="secondary sm">Let in</button>
                    </form>
                  )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
