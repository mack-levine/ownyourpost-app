import 'server-only';
import type { XApp, XSpendGuard } from '@sentstamp/connectors';
import { platformApp } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';

// X's app credentials (entered at /setup) and the optional monthly X post cap (engine_config 'x_monthly_post_cap',
// migration 0052). X's prepaid credit and console spending limit are the main guard; the cap is an extra one.

export async function xApp(): Promise<XApp | null> {
  const app = await platformApp('x');
  return app ? { clientId: app.appId, clientSecret: app.appSecret } : null;
}

/** This month's X post cap: null when none is set (no limit), 0 when X posting is off. Matches engine_x_reserve_post. */
export async function xMonthlyCap(): Promise<number | null> {
  const { data } = await adminClient().from('engine_config').select('value').eq('key', 'x_monthly_post_cap').maybeSingle();
  const v = String(data?.value ?? '').trim();
  if (!v) return null;
  return /^[0-9]{1,7}$/.test(v) ? Number(v) : 0;
}

export function xSpend(db: ReturnType<typeof adminClient>): XSpendGuard {
  return {
    reserve: async () => {
      const { data, error } = await db.rpc('engine_x_reserve_post');
      if (error) throw new Error(`engine_x_reserve_post: ${error.code}`);
      const r = data as { ok?: boolean; cap?: number; month?: string } | null;
      return r?.ok === true && typeof r.month === 'string' ? { ok: true, month: r.month } : { ok: false, cap: Number(r?.cap) || 0 };
    },
    release: async (month) => {
      const { error } = await db.rpc('engine_x_release_post', { p_month: month });
      if (error) throw new Error(`engine_x_release_post: ${error.code}`);
    },
  };
}
