import { Readable } from 'node:stream';
import { mediaStore, uploadSecret } from '@/lib/media-server';
import { verifyMediaTicket } from '@/lib/public-media';

export const dynamic = 'force-dynamic';

async function bytesOf(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return new Uint8Array(Buffer.concat(chunks));
}

/** TikTok pulls photo files from here. The link is signed and short-lived. No redirect. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const key = url.searchParams.get('k') ?? '';
  const exp = url.searchParams.get('e') ?? '';
  const sig = url.searchParams.get('s') ?? '';
  let secret: string;
  try {
    secret = uploadSecret();
  } catch {
    return new Response('This media link is not valid.', { status: 403 });
  }
  if (!verifyMediaTicket(key, exp, sig, secret, Date.now())) {
    return new Response('This media link is not valid.', { status: 403 });
  }
  try {
    const bytes = await bytesOf(await mediaStore().get(key));
    const body = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(body).set(bytes);
    const mime = key.endsWith('.png') ? 'image/png' : key.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    return new Response(body, {
      headers: { 'content-type': mime, 'cache-control': 'private, max-age=60' },
    });
  } catch {
    return new Response('That file is not available.', { status: 404 });
  }
}
