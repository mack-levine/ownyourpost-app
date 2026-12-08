import type { NextRequest } from 'next/server';
import { facebookSignIn, pageForHandle, type FacebookPageTokens } from '@sentstamp/connectors';
import { metaCallback } from '@/lib/meta-callback';

export const dynamic = 'force-dynamic';

export const GET = (request: NextRequest) => metaCallback(request, 'facebook', async ({ handle, ...i }) => {
  const { userId, pages } = await facebookSignIn(i);
  const page = pageForHandle(pages, handle);
  if (!page) return { notice: pages.length ? 'wrong_facebook_account' : 'facebook_no_pages' };
  if (!page.mayPost) return { notice: 'facebook_not_allowed' };
  const tokens: FacebookPageTokens = { pageId: page.id, pageName: page.name, userId, accessToken: page.accessToken, obtainedAt: Date.now() };
  return { tokens, expiresAt: null };
});
