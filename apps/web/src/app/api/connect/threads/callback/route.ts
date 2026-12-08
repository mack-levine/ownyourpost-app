import type { NextRequest } from 'next/server';
import { threadsSignIn } from '@sentstamp/connectors';
import { metaCallback } from '@/lib/meta-callback';

export const dynamic = 'force-dynamic';

export const GET = (request: NextRequest) => metaCallback(request, 'threads', async ({ handle, ...i }) => {
  const tokens = await threadsSignIn(i);
  if (tokens.username.toLowerCase() !== handle.toLowerCase()) return { notice: 'wrong_threads_account' };
  return { tokens, expiresAt: tokens.expiresAt };
});
