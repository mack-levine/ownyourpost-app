'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { adminClient } from '@/lib/supabase/admin';

export interface OnboardingState {
  errors: Record<string, string | undefined>;
  formError?: string;
  values?: Record<string, string>;
}

const schema = z.object({
  orgName: z.string().trim().min(1, 'Enter a name.').max(80).optional(),
  name: z.string().trim().min(1, 'Enter the business name.').max(80, 'Keep it under 80 characters.'),
  timezone: z.string().refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz), 'Pick a timezone from the list.'),
  website: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Enter a full web address starting with https://' })]),
});

export async function createBusiness(_prev: OnboardingState, form: FormData): Promise<OnboardingState> {
  const { supabase, user } = await requireUser();
  const values = Object.fromEntries(['orgName', 'name', 'timezone', 'website'].map((k) => [k, String(form.get(k) ?? '')]));
  const parsed = schema.safeParse({ ...values, orgName: form.has('orgName') ? values.orgName : undefined });
  if (!parsed.success) {
    const errors: OnboardingState['errors'] = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { errors, values };
  }

  // The caller may add a business only to an org they own; the function re-checks this in SQL.
  const { data: owned } = await supabase.from('org_owners').select('org_id').eq('user_id', user.id).limit(1);
  const orgId = owned?.[0]?.org_id ?? null;
  if (!orgId && !parsed.data.orgName) return { errors: { orgName: 'Enter a name.' }, values };

  const { data, error } = await adminClient().rpc('create_workspace', {
    p_user_id: user.id,
    p_org_id: orgId,
    p_org_name: parsed.data.orgName ?? null,
    p_name: parsed.data.name,
    p_timezone: parsed.data.timezone,
    p_website: parsed.data.website || null,
  });
  if (error || !data) {
    console.error('create_workspace failed', error?.code);
    return { errors: {}, values, formError: 'We could not add the business. Nothing was saved. Try again.' };
  }
  redirect(`/w/${data as string}/accounts?notice=welcome`);
}
