import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';

// The native replies worker (docs/platforms/instagram-replies.md), for a scheduler to call every minute with
// REPLIES_WORKER_KEY as a bearer token. Off, answering 404, unless REPLIES_NATIVE=on.
//
// It refuses to run without a real transport: a fake one would record replies as sent when nothing was. The Meta
// transport (packages/replies/src/transport.ts) is built and tested against recorded answers, but looking up each
// account's Instagram token for it is not connected in this build, so this answers 501 until that is done and
// reviewed. Nothing here sends anything today.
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
  return NextResponse.json({ error: 'The Meta transport needs its account token lookup connected and reviewed before it can run.' }, { status: 501 });
}
