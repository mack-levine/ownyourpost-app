import { createHmac, timingSafeEqual } from 'node:crypto';

// A signed record of what the server agreed to accept, so the completion step can't be
// pointed at another workspace, key, type or size.
export interface UploadTicket {
  workspaceId: string;
  userId: string;
  assetId: string;
  key: string;
  mime: string;
  kind: 'image' | 'video';
  bytes: number;
  method: 'single' | 'multipart';
  uploadId?: string;
  partCount?: number;
  exp: number; // unix seconds
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const mac = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest();

export function signTicket(t: UploadTicket, secret: string): string {
  const body = b64(JSON.stringify(t));
  return `${body}.${b64(mac(secret, body))}`;
}

export function verifyTicket(token: string, secret: string, now = Date.now()): UploadTicket | null {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = mac(secret, body);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as UploadTicket;
    return t.exp * 1000 > now ? t : null;
  } catch {
    return null;
  }
}
