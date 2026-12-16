import 'server-only';
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { appOrigin, META_PROVIDERS, platformApp, type MetaProvider } from '@/lib/platform-apps';
import { adminClient } from '@/lib/supabase/admin';
import { forgetMetaUser, signedRequestUser, type RemovalStore } from '@/lib/meta-removal';
import { hasTokenKey, tokenKey } from '@/lib/token-box';

// Meta calls these addresses when someone removes Own Your Post in a platform's settings (the "uninstall" or
// "deauthorize" callback) and when they ask for their data to be deleted (the "delete" callback,
// ?kind=delete). Both carry a request signed with that platform's app secret. Either way we delete that
// person's saved sign-in; the account then shows "Needs to be connected again". Their posts are theirs and
// are not touched.

const PAGE = 500;   // accounts per read, under the database's per-request row limit
const CHUNK = 100;  // account ids per secrets read: at most one row comes back for each

export async function metaRemoved(request: Request, provider: MetaProvider) {
  const { platform, label } = META_PROVIDERS[provider];
  const kind = new URL(request.url).searchParams.get('kind');
  const app = hasTokenKey() ? await platformApp(provider) : null;
  if (!app) return NextResponse.json({ error: 'not set up' }, { status: 503 });
  let signed: string | null;
  try {
    signed = String((await request.formData()).get('signed_request') ?? '');
  } catch {
    signed = null;
  }
  const metaUserId = signedRequestUser(app.appSecret, signed);
  if (!metaUserId) return NextResponse.json({ error: 'bad signature' }, { status: 400 });

  const db = adminClient();
  const store: RemovalStore = {
    // Read page by page: the database returns a limited number of rows per request, and a sign-in missed
    // here would survive a deletion we then confirm.
    secrets: async () => {
      const ids: string[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from('social_accounts').select('id').eq('platform', platform).order('id').range(from, from + PAGE - 1);
        if (error) throw new Error(`social_accounts: ${error.code}`);
        ids.push(...(data ?? []).map((a) => a.id as string));
        if ((data ?? []).length < PAGE) break;
      }
      const out: { accountId: string; ciphertext: string }[] = [];
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { data, error } = await db.from('account_secrets').select('account_id, ciphertext').in('account_id', ids.slice(i, i + CHUNK));
        if (error) throw new Error(`account_secrets: ${error.code}`);
        out.push(...(data ?? []).map((s) => ({ accountId: s.account_id as string, ciphertext: s.ciphertext as string })));
      }
      return out;
    },
    forget: async (accountId, ciphertext) => {
      const { data, error } = await db.rpc('forget_account_secret', { p_account_id: accountId, p_ciphertext: ciphertext });
      if (error) throw new Error(`forget_account_secret: ${error.code}`);
      if (data !== true) return false;
      // Own Your Replies keeps comment and private-reply records per Instagram account (migration 0066). They go
      // with the sign-in. PGRST202: that migration isn't applied here, so there is nothing to delete.
      const r = await db.rpc('replies_forget_account', { p_account_id: accountId });
      if (r.error && r.error.code !== 'PGRST202') throw new Error(`replies_forget_account: ${r.error.code}`);
      return true;
    },
  };
  const forgotten = await forgetMetaUser(store, tokenKey(), metaUserId);
  if (kind !== 'delete') return NextResponse.json({ ok: true });
  // Meta's data deletion contract: where the person can check on the request, and a code for it.
  const code = randomUUID();
  console.warn(`${label} data deletion ${code}: ${forgotten} saved sign-in(s) deleted`);
  return NextResponse.json({ url: `${await appOrigin()}/api/connect/${provider}/removed?code=${code}`, confirmation_code: code });
}

// The status address given to Meta above. Deletion happens at once, so there is nothing to look up.
export function metaRemovedStatus(provider: MetaProvider) {
  return new NextResponse(`Own Your Post deleted the saved ${META_PROVIDERS[provider].label} sign-in for this request when it arrived. Nothing else was stored.`, {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
