import { NextResponse } from 'next/server';
import { MAX_WEBHOOK_BYTES, parseWebhook, receive, signatureValid, verifyChallenge } from '@sentstamp/replies';
import { platformApp } from '@/lib/platform-apps';
import { call } from '@/lib/replies/store';

// Instagram comment webhooks for native replies (docs/platforms/instagram-replies.md). Off, and answering 404, unless
// REPLIES_NATIVE=on. Each comment is stored (keyword word and a keyed hash of the commenter only) before Meta gets
// its 200; matching and sending happen later in the worker. Nothing here sends anything.
export const dynamic = 'force-dynamic';

const off = () => process.env.REPLIES_NATIVE !== 'on';
const notFound = () => new NextResponse(null, { status: 404 });

export async function GET(request: Request) {
  if (off()) return notFound();
  const token = process.env.REPLIES_WEBHOOK_VERIFY_TOKEN ?? '';
  if (token.length < 24) return notFound();
  const challenge = verifyChallenge(new URL(request.url).searchParams, token);
  return challenge === null ? new NextResponse(null, { status: 403 }) : new NextResponse(challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
}

export async function POST(request: Request) {
  if (off()) return notFound();
  const actorKey = process.env.REPLIES_ACTOR_KEY ?? '';
  const app = await platformApp('instagram').catch(() => null);
  if (actorKey.length < 32 || !app?.appSecret) return new NextResponse(null, { status: 503 });
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_WEBHOOK_BYTES) return new NextResponse(null, { status: 413 });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > MAX_WEBHOOK_BYTES) return new NextResponse(null, { status: 413 });
  if (!signatureValid(raw, request.headers.get('x-hub-signature-256'), app.appSecret)) return new NextResponse(null, { status: 401 });
  let parsed;
  try { parsed = parseWebhook(raw, actorKey); } catch { return new NextResponse(null, { status: 400 }); }
  // Stored before answering; a failure answers 500 so Meta delivers it again (a repeat is stored once).
  try {
    await receive(async (fn, args) => [await call(fn, args)], parsed.comments);
  } catch {
    return new NextResponse(null, { status: 500 });
  }
  return new NextResponse(null, { status: 200 });
}
