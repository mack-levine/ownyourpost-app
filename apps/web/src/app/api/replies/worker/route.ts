import { NextResponse } from 'next/server';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { META_VERSION } from '@sentstamp/connectors';
import { MetaReplyTransport, runOnce, type Rpc } from '@sentstamp/replies';
import { accountSecrets } from '@/lib/publisher';
import { replyTokens } from '@/lib/replies/native-tokens';
import { adminClient } from '@/lib/supabase/admin';
import { hasTokenKey, tokenKey } from '@/lib/token-box';

// The native replies worker (docs/platforms/instagram-replies.md), for a scheduler to call every minute with
// REPLIES_WORKER_KEY as a bearer token. Off, answering 404, unless REPLIES_NATIVE=on, and it sends nothing unless
// REPLIES_NATIVE_TRANSPORT=meta as well. It only ever replies for offers an owner approved, word for word.
export const dynamic = 'force-dynamic';

const same = (a: string, b: string) => {
  const x = createHash('sha256').update(a).digest(); const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};

export async function POST(request: Request) {
  if (process.env.REPLIES_NATIVE !== 'on') return new NextResponse(null, { status: 404 });
  const want = process.env.REPLIES_WORKER_KEY ?? '';
  const got = /^Bearer (\S{32,200})$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  if (want.length < 32 || !got || !same(got, want)) return NextResponse.json({ error: 'not allowed' }, { status: 401 });
  if (process.env.REPLIES_NATIVE_TRANSPORT !== 'meta') {
    return NextResponse.json({ error: 'No reply transport is switched on, so nothing was matched or sent.' }, { status: 503 });
  }
  if (!hasTokenKey()) return NextResponse.json({ error: 'not set up' }, { status: 503 });

  const db = adminClient();
  // Set-returning functions come back as rows; the others as one value.
  const rpc: Rpc = async (fn, args) => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.code}`);
    return Array.isArray(data) ? data : [data];
  };
  const accounts = async (instagramId: string) => {
    const { data, error } = await db.from('social_accounts').select('id').eq('platform', 'instagram')
      .eq('platform_account_id', instagramId).is('removed_at', null).order('id');
    if (error) throw new Error(`social_accounts: ${error.code}`);
    return (data ?? []).map((a) => a.id as string);
  };
  const transport = new MetaReplyTransport({
    enabled: true, env: process.env, graphVersion: META_VERSION,
    tokenFor: replyTokens(accounts, accountSecrets(db), tokenKey()),
  });
  try {
    return NextResponse.json(await runOnce(rpc, transport, `worker-${randomUUID()}`));
  } catch (e) {
    console.error('replies worker:', e instanceof Error ? e.message : 'error');
    return NextResponse.json({ error: 'The run stopped part way. Anything already sent is recorded.' }, { status: 500 });
  }
}
