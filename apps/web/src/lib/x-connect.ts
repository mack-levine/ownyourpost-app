import 'server-only';
import type { XApp, XSpendGuard } from '@sentstamp/connectors';
import { platformApp } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';

// X's app credentials (entered at /setup) and the monthly X post cap (engine_config 'x_monthly_post_cap',
// migration 0052). X charges for every call that posts or reads, so with no cap set nothing goes to X at all.

export async function xApp(): Promise<XApp | null> {
  const app = await platformApp('x');
  return app ? { clientId: app.appId, clientSecret: app.appSecret } : null;
}

/** This month's X post cap; 0 when none is set, which means X posting is off. */
export async function xMonthlyCap(): Promise<number> {
  const { data } = await adminClient().from('engine_config').select('value').eq('key', 'x_monthly_post_cap').maybeSingle();
  const n = Number(String(data?.value ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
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
