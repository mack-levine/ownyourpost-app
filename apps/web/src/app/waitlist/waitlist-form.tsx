'use client';

import { useActionState } from 'react';
import { joinWaitlist, type WaitlistState } from './actions';

export function WaitlistForm({ platforms }: { platforms: { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState<WaitlistState, FormData>(joinWaitlist, { status: 'idle' });
  if (state.status === 'added') {
    return (
      <section className="card" role="status">
        <h2>You’re on the list</h2>
        <p className="muted">Thanks. I’ll let you know when it opens.</p>
      </section>
    );
  }
  const v = state.values;
  const err = (k: string) => state.errors?.[k];
  const picked = new Set(v?.platforms ?? []);
  return (
    <form action={action} className="card stack" noValidate>
      <label>
        Name
        <input name="name" required maxLength={100} autoComplete="name" defaultValue={v?.name} aria-invalid={!!err('name')} aria-describedby="e-name" />
        <span id="e-name" className="field-error">{err('name')}</span>
      </label>
      <label>
        Email
        <input
          name="email" type="email" required maxLength={254} autoComplete="email" inputMode="email" autoCapitalize="none" spellCheck={false}
          defaultValue={v?.email} aria-invalid={!!err('email')} aria-describedby="e-email"
        />
        <span id="e-email" className="field-error">{err('email')}</span>
      </label>
      <fieldset className="stack" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
        <legend>Where do you post? <span className="muted">(optional)</span></legend>
        <div className="row" style={{ flexWrap: 'wrap', gap: '6px 16px' }}>
          {platforms.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" name="platform" value={p.id} defaultChecked={picked.has(p.id)} /> <span>{p.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        What businesses would you use it for? <span className="muted">(optional)</span>
        <textarea name="businesses" rows={3} maxLength={500} defaultValue={v?.businesses} aria-invalid={!!err('businesses')} aria-describedby="e-biz" />
        <span id="e-biz" className="field-error">{err('businesses')}</span>
      </label>
      {/* Left empty by people; bots fill every field. Hidden from screen readers and the tab order. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label>Company <input name="company" tabIndex={-1} autoComplete="off" /></label>
      </div>
      <button type="submit" disabled={pending}>{pending ? 'Adding you…' : 'Join the waitlist'}</button>
      <div role="status" aria-live="polite">
        {state.status === 'busy' && <p className="notice bad">A lot of people joined in the last hour. Try again in a few minutes.</p>}
        {state.status === 'error' && <p className="notice bad">That didn’t go through. Try again in a minute.</p>}
      </div>
    </form>
  );
}
