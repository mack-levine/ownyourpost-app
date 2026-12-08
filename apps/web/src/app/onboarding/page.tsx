import type { Metadata } from 'next';
import { AppShell } from '../ui/shell';
import { requireUser } from '@/lib/auth';
import { OnboardingForm } from './onboarding-form';

export const metadata: Metadata = { title: 'Add a business' };
export const dynamic = 'force-dynamic';

export default async function OnboardingPage() {
  const { supabase, user } = await requireUser();
  const { data: owned } = await supabase.from('org_owners').select('org_id').eq('user_id', user.id).limit(1);
  const zones = Intl.supportedValuesOf('timeZone');
  return (
    <AppShell>
      <div className="page-head">
        <div>
          <h1>Add a business</h1>
          <p className="sub">Name it and set its time zone. Its accounts come next.</p>
        </div>
      </div>
      <div style={{ maxWidth: 560 }}><OnboardingForm needsOrg={!owned?.length} zones={zones} /></div>
    </AppShell>
  );
}
