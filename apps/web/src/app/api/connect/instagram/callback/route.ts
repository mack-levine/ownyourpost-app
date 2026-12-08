import type { NextRequest } from 'next/server';
import { instagramSignIn, instagramTokensFor } from '@sentstamp/connectors';
import { metaCallback } from '@/lib/meta-callback';

export const dynamic = 'force-dynamic';

// Unified login: the owner picks a business portfolio and the Instagram accounts Own Your Post may use. Only
// the one this account is for is kept. The token has no end date (docs/platforms/instagram.md, 2026-12-03).
export const GET = (request: NextRequest) => metaCallback(request, 'instagram', async ({ handle, ...i }) => {
  const signedIn = await instagramSignIn({ ...i, want: handle });
  const tokens = instagramTokensFor(signedIn, handle);
  if (!tokens) {
    return { notice: signedIn.incomplete ? 'instagram_too_many_accounts' : signedIn.accounts.length ? 'wrong_instagram_account' : 'instagram_no_accounts' };
  }
  return { tokens, expiresAt: null };
});
