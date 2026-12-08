'use client';

import { useActionState, useEffect, useState } from 'react';
import { createBusiness, type OnboardingState } from './actions';

export function OnboardingForm({ needsOrg, zones }: { needsOrg: boolean; zones: string[] }) {
  const [state, action, pending] = useActionState<OnboardingState, FormData>(createBusiness, { errors: {} });
  const v = state.values ?? {};
  const err = (k: string) => state.errors[k];
  // Start on this device's own time zone; New York until the browser tells us.
  const [zone, setZone] = useState(v.timezone ?? 'America/New_York');
  useEffect(() => {
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!v.timezone && zones.includes(here)) setZone(here);
  }, [v.timezone, zones]);

  return (
    <form action={action} className="card" noValidate>
      {needsOrg && (
        <label>
          Your company or team name
          <input name="orgName" required maxLength={80} defaultValue={v.orgName} aria-invalid={!!err('orgName')} aria-describedby="e-org" autoComplete="organization" />
          <span className="muted">Groups your businesses under one owner. You can add more businesses to it later.</span>
          <span id="e-org" className="field-error">{err('orgName')}</span>
        </label>
      )}
      <label>
        Business name
        <input name="name" required maxLength={80} defaultValue={v.name} aria-invalid={!!err('name')} aria-describedby="e-name" autoComplete="off" />
        <span id="e-name" className="field-error">{err('name')}</span>
      </label>
      <label>
        Time zone
        <select name="timezone" value={zone} onChange={(e) => setZone(e.target.value)} aria-invalid={!!err('timezone')} aria-describedby="e-tz">
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
        </select>
        <span className="muted">Post times are shown and scheduled in this zone.</span>
        <span id="e-tz" className="field-error">{err('timezone')}</span>
      </label>
      <label>
        Website (optional)
        <input name="website" type="url" inputMode="url" placeholder="https://" defaultValue={v.website} aria-invalid={!!err('website')} aria-describedby="e-web" autoCapitalize="none" />
        <span id="e-web" className="field-error">{err('website')}</span>
      </label>
      {state.formError && <p className="notice bad" role="alert">{state.formError}</p>}
      <button type="submit" disabled={pending}>{pending ? 'Adding…' : 'Add business'}</button>
    </form>
  );
}
